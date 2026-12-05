import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { createUser, resetDb } from "../helpers";

// Round trip of scripts/db: back up the test database, restore it into a scratch
// database created next to it, verify it, then drop the scratch database.
const hasPgTools = ["pg_dump", "pg_restore", "psql"].every((tool) => !spawnSync(tool, ["--version"]).error);
// CI must exercise the round trip: missing client tools there are a failure, not a skip.
if (process.env.CI === "true" && !hasPgTools) throw new Error("pg_dump, pg_restore and psql must be on PATH in CI");

/** Runs one query against `url` with psql and returns the trimmed output. */
function query(url: string, sql: string) {
  const r = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-At", "-d", url, "-c", sql], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

const RELATIONS_SQL = `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','S') AND n.nspname = 'public'`;

function run(script: string, ...args: string[]) {
  const r = spawnSync("bash", [path.join("scripts/db", script), ...args], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("database scripts refuse unsafe input", () => {
  it("require an explicit connection URL", () => {
    for (const script of ["backup.sh", "restore.sh", "verify-restore.sh"]) {
      const r = run(script);
      expect(r.code).toBe(2);
      expect(r.out).toContain("usage:");
    }
  });

  it("reject a URL that would fall back to libpq's default host or port", () => {
    for (const url of ["postgresql://hub:hub@localhost/collab_hub", "postgresql:///collab_hub", "postgresql://hub@db.example.test:5432/"]) {
      const r = run("verify-restore.sh", url);
      expect(r.code, url).toBe(2);
      expect(r.out).toContain("host, port and database are required");
    }
  });
});

describe.skipIf(!hasPgTools)("backup, restore and verify", () => {
  const source = new URL(process.env.DATABASE_URL!);
  const scratchName = `${source.pathname.slice(1)}_restore_${Math.random().toString(36).slice(2, 8)}`;
  const scratch = new URL(source);
  scratch.pathname = `/${scratchName}`;
  scratch.search = "";
  const outDir = mkdtempSync(path.join(tmpdir(), "beehub-backup-"));

  beforeAll(async () => {
    await resetDb();
    await createUser();
    await createUser();
    await db.$executeRawUnsafe(`CREATE DATABASE "${scratchName}"`);
  });

  // DROP DATABASE waits for a checkpoint, which took over 3 minutes on a busy shared dev server.
  afterAll(async () => {
    rmSync(outDir, { recursive: true, force: true });
    await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`);
  }, 300_000);

  it("restores a backup into an empty database with the same rows, and won't restore over data", { timeout: 180_000 }, () => {
    const backup = run("backup.sh", source.toString(), outDir);
    expect(backup.code, backup.out).toBe(0);
    const dump = readdirSync(outDir).find((f) => f.endsWith(".dump"));
    expect(readdirSync(outDir)).toEqual([dump, `${dump}.sha256`]);
    const file = path.join(outDir, dump!);

    // A table's row type shares its name, so this stray type makes the restore fail
    // at the last table, after every other table was created. All of them must roll back.
    query(scratch.toString(), `CREATE TYPE "UserTag" AS (x int)`);
    const failed = run("restore.sh", scratch.toString(), file);
    expect(failed.code, failed.out).not.toBe(0);
    expect(failed.out).toContain("rolled back");
    expect(query(scratch.toString(), RELATIONS_SQL)).toBe("0");
    query(scratch.toString(), `DROP TYPE "UserTag"`);

    const restore = run("restore.sh", scratch.toString(), file);
    expect(restore.code, restore.out).toBe(0);

    const verify = run("verify-restore.sh", scratch.toString(), source.toString());
    expect(verify.code, verify.out).toBe(0);
    expect(verify.out).toContain("extension citext");
    expect(verify.out).toContain("row counts match");
    expect(verify.out).toContain("RESTORE VERIFIED");

    const again = run("restore.sh", scratch.toString(), file);
    expect(again.code).not.toBe(0);
    expect(again.out).toContain("not empty");
  });
});
