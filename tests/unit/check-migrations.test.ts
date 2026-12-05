import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeMigration, checkMigrations, splitStatements } from "../../scripts/ci/check-migrations.mjs";

const messages = (sql: string) => analyzeMigration(sql).destructive.map((f) => f.message);

describe("splitStatements", () => {
  it("drops comments, empties strings and dollar-quoted bodies, and records start lines", () => {
    const sql = [
      "-- DROP TABLE \"User\";",
      "UPDATE \"Note\" SET \"text\" = 'DROP TABLE x; ok' WHERE id = '1';",
      "/* DROP COLUMN \"a\"; */",
      "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $body$ DROP TABLE \"User\"; $body$;",
      "SELECT E'it\\'s; fine';",
    ].join("\n");
    expect(splitStatements(sql)).toEqual([
      { text: "UPDATE \"Note\" SET \"text\" = '' WHERE id = ''", line: 2 },
      { text: "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$$$", line: 4 },
      { text: "SELECT E''", line: 5 },
    ]);
  });
});

describe("analyzeMigration", () => {
  it("accepts the additive changes the existing migrations make", () => {
    const sql = `
      ALTER TABLE "Profile" ADD COLUMN "avatarArt" TEXT;
      ALTER TABLE "PostTag" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
      ALTER TABLE "User" ADD COLUMN "termsVersion" TEXT,
      ADD COLUMN "deletionScheduledFor" TIMESTAMP(3);
      ALTER TYPE "EmailStatus" ADD VALUE 'SUPPRESSED';
      CREATE TABLE "Widget" ("id" TEXT NOT NULL, CONSTRAINT "Widget_pkey" PRIMARY KEY ("id"));
      CREATE INDEX "Widget_id_idx" ON "Widget"("id");
      ALTER TABLE "Widget" ADD COLUMN "userId" TEXT NOT NULL;
      ALTER TABLE "Widget" ADD CONSTRAINT "Widget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id");
      ALTER TABLE "Widget" DROP CONSTRAINT "Widget_userId_fkey";
      ALTER TABLE "Widget" RENAME CONSTRAINT "a" TO "b";
      ALTER INDEX "a" RENAME TO "b";
      DROP INDEX "Message_conversationId_createdAt_idx";
      ALTER TABLE "Post" ADD COLUMN "doc" tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED;
      CREATE INDEX CONCURRENTLY "Post_doc_idx" ON "Post" USING GIN ("doc");
    `;
    const report = analyzeMigration(sql);
    expect(report.destructive).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it.each([
    ['DROP TABLE "Widget";', /DROP TABLE/],
    ['DROP TYPE IF EXISTS "Kind";', /DROP TYPE/],
    ["DROP FUNCTION search_words(TEXT);", /DROP FUNCTION/],
    ['DROP MATERIALIZED VIEW "Stats";', /DROP MATERIALIZED VIEW/],
    ['TRUNCATE "Job";', /TRUNCATE/],
    ['ALTER TABLE "User" DROP COLUMN "bio";', /Dropping the column "bio" of "User"/],
    ['ALTER TABLE "User" DROP "bio";', /Dropping the column "bio"/],
    ['ALTER TABLE "User" ADD COLUMN "x" TEXT, DROP COLUMN IF EXISTS "y";', /Dropping the column "y"/],
    ['ALTER TABLE "User" RENAME COLUMN "bio" TO "about";', /Renaming the column "bio" of "User"/],
    ['ALTER TABLE "User" RENAME "bio" TO "about";', /Renaming the column "bio"/],
    ['ALTER TABLE "User" RENAME TO "Member";', /Renaming the table "User"/],
    ['ALTER TYPE "Kind" RENAME VALUE \'A\' TO \'B\';', /Renaming TYPE "Kind"/],
    ['ALTER TYPE "Kind" RENAME TO "Sort";', /Renaming TYPE "Kind"/],
    ['ALTER TABLE "User" ALTER COLUMN "bio" SET NOT NULL;', /SET NOT NULL on "User"."bio"/],
    ['ALTER TABLE "User" ADD COLUMN "plan" TEXT NOT NULL;', /NOT NULL column "plan"/],
    ['alter table public."User" add "plan" text not null;', /NOT NULL column "plan"/],
  ])("flags %s", (sql, expected) => {
    const found = messages(sql);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(expected);
  });

  it("reports the line of the destructive statement", () => {
    const report = analyzeMigration('-- comment\nALTER TABLE "User" ADD COLUMN "x" TEXT;\n\nALTER TABLE "User"\n  DROP COLUMN "bio";\n');
    expect(report.destructive.map((f) => f.line)).toEqual([4]);
  });

  it("accepts SET NOT NULL when the migration gives the column a default", () => {
    expect(messages('ALTER TABLE "User" ALTER COLUMN "plan" SET DEFAULT \'free\', ALTER COLUMN "plan" SET NOT NULL;')).toEqual([]);
    expect(messages('ALTER TABLE "User" ALTER COLUMN "plan" SET DEFAULT \'free\';\nUPDATE "User" SET "plan" = \'free\' WHERE "plan" IS NULL;\nALTER TABLE "User" ALTER COLUMN "plan" SET NOT NULL;')).toEqual([]);
    // A default on another column does not count.
    expect(messages('ALTER TABLE "User" ALTER COLUMN "tier" SET DEFAULT \'x\';\nALTER TABLE "User" ALTER COLUMN "plan" SET NOT NULL;')).toHaveLength(1);
  });

  it("ignores destructive words inside comments, strings and function bodies", () => {
    const sql = `
      -- We used to DROP TABLE "Old" here.
      UPDATE "EmailOutbox" SET "text" = 'DROP COLUMN; TRUNCATE' WHERE "text" LIKE '%token=%';
      CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN TRUNCATE "Job"; RETURN NEW; END $$;
    `;
    expect(messages(sql)).toEqual([]);
  });

  it("warns about blocking index builds and type changes on existing tables", () => {
    const report = analyzeMigration('CREATE UNIQUE INDEX "User_x_key" ON "User"("x");\nALTER TABLE "User" ALTER COLUMN "x" TYPE BIGINT;');
    expect(report.destructive).toEqual([]);
    expect(report.warnings.map((w) => w.message)).toEqual([
      expect.stringMatching(/CREATE INDEX on the existing table "User" without CONCURRENTLY/),
      expect.stringMatching(/Changing the type of "User"."x"/),
    ]);
  });

  it("reads the allow-destructive marker and rejects one without a reason", () => {
    expect(analyzeMigration('-- allow-destructive: "bio" unused since release 42 (#170)\nALTER TABLE "User" DROP COLUMN "bio";').marker).toBe('"bio" unused since release 42 (#170)');
    for (const marker of ["-- allow-destructive:", "-- allow-destructive: <reason>"]) {
      const report = analyzeMigration(`${marker}\nDROP TABLE "Old";`);
      expect(report.marker).toBeNull();
      expect(report.markerProblem).toMatch(/needs a real reason/);
    }
  });
});

describe("checkMigrations against git", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe", encoding: "utf8" });
  const write = (folder: string, sql: string) => {
    mkdirSync(path.join(repo, "prisma/migrations", folder), { recursive: true });
    writeFileSync(path.join(repo, "prisma/migrations", folder, "migration.sql"), sql);
  };
  const run = () => checkMigrations({ cwd: repo, base: "main", dir: "prisma/migrations" });

  function setup() {
    repo = mkdtempSync(path.join(os.tmpdir(), "beehub-migrations-"));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "ci@example.invalid");
    git("config", "user.name", "CI");
    git("config", "commit.gpgsign", "false");
    // Destructive, but already on main: the guard must not fail on it.
    write("20261101000000_init", 'CREATE TABLE "User" ("id" TEXT NOT NULL);\nDROP TABLE "Legacy";\n');
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
  }

  afterEach(() => {
    if (repo) rmSync(repo, { recursive: true, force: true });
  });

  it("passes when there is no new migration, even though main holds a destructive one", () => {
    setup();
    const outcome = run();
    expect(outcome.ok).toBe(true);
    expect(outcome.folders).toEqual([]);
  });

  it("fails on a destructive statement in a new folder and passes with a reasoned marker", () => {
    setup();
    write("20261206184000_drop_bio", 'ALTER TABLE "User" DROP COLUMN "bio";\n');
    let outcome = run();
    expect(outcome.ok).toBe(false);
    expect(outcome.folders).toEqual(["20261206184000_drop_bio"]);
    expect(outcome.results).toEqual([
      expect.objectContaining({ level: "error", file: "prisma/migrations/20261206184000_drop_bio/migration.sql", line: 1 }),
    ]);

    write("20261206184000_drop_bio", '-- allow-destructive: "bio" has not been read or written since the previous release\nALTER TABLE "User" DROP COLUMN "bio";\n');
    outcome = run();
    expect(outcome.ok).toBe(true);
    expect(outcome.results).toEqual([expect.objectContaining({ level: "notice", line: 2 })]);
  });

  it("does not count migrations that reached main after the branch was cut", () => {
    setup();
    git("checkout", "-q", "main");
    write("20261102000000_later", 'DROP TABLE "Other";\n');
    git("add", ".");
    git("commit", "-q", "-m", "later on main");
    git("checkout", "-q", "feature");
    git("merge", "-q", "--no-edit", "main");
    expect(run()).toMatchObject({ ok: true, folders: [] });
  });

  it("fails when a migration that is on main is edited or removed", () => {
    setup();
    write("20261101000000_init", 'CREATE TABLE "User" ("id" TEXT NOT NULL);\n');
    let outcome = run();
    expect(outcome.ok).toBe(false);
    expect(outcome.results[0]).toMatchObject({ level: "error", file: "prisma/migrations/20261101000000_init/migration.sql" });
    expect(outcome.results[0]?.message).toMatch(/already on main/);

    git("checkout", "-q", "--", ".");
    rmSync(path.join(repo, "prisma/migrations/20261101000000_init"), { recursive: true });
    expect(readdirSync(path.join(repo, "prisma/migrations"))).toEqual([]);
    outcome = run();
    expect(outcome.ok).toBe(false);
    expect(outcome.results[0]).toMatchObject({ level: "error", file: "prisma/migrations/20261101000000_init/migration.sql" });
  });

  it("rejects a badly named folder and warns when a new folder sorts before main's newest", () => {
    setup();
    write("add-widget", 'ALTER TABLE "User" ADD COLUMN "x" TEXT;\n');
    write("20261001000000_early", 'ALTER TABLE "User" ADD COLUMN "y" TEXT;\n');
    const outcome = run();
    expect(outcome.ok).toBe(false);
    expect(outcome.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ level: "warning", file: "prisma/migrations/20261001000000_early" }),
        expect.objectContaining({ level: "error", file: "prisma/migrations/add-widget" }),
      ]),
    );
  });

  it("explains a missing base branch", () => {
    setup();
    expect(() => checkMigrations({ cwd: repo, base: "origin/nope", dir: "prisma/migrations" })).toThrow(/fetch-depth: 0/);
  });
});
