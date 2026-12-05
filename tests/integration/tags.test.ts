import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { deleteAccount } from "@/server/auth/service";
import { logger } from "@/server/logger";
import { SCHEDULE } from "@/server/jobs/schedule";
import { createOpportunity } from "@/server/opportunities";
import { createOrganization } from "@/server/organizations";
import { createPost } from "@/server/posts";
import { createProject, updateProject } from "@/server/projects";
import { reconcileTagUsage, setUserTags, TagUsageChanges } from "@/server/tags";
import { createUser, resetDb, setSkills } from "../helpers";

const post = (body: string) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [] });
const projectInput = (slug: string, extra: Record<string, unknown> = {}) => ({
  name: `Project ${slug}`,
  slug,
  summary: "An AI assistant that helps students study better.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: [] as string[],
  topics: [] as string[],
  ...extra,
});
const oppInput = (owner: string, extra: Record<string, unknown> = {}) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer for our study assistant",
  description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: [] as string[],
  topics: [] as string[],
  publish: true,
  ...extra,
});

/** usageCount of every tag, by slug (tags with a zero count included). */
async function usage() {
  const rows = await db.tag.findMany({ select: { slug: true, usageCount: true }, orderBy: { slug: "asc" } });
  return Object.fromEntries(rows.map((r) => [r.slug, r.usageCount]));
}

describe("tag usage counts", () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());

  it("adds and removes only the changed links, across every kind of entity", async () => {
    const ana = await createUser();
    await setSkills(ana, ["React", "TypeScript"], { interests: ["Education"] });
    const project = await createProject(ana, projectInput("study", { tech: ["Python", "React"], topics: ["Education"] }));
    await createOrganization(ana, { name: "Acme Labs", slug: "acme-labs", type: "STARTUP", tags: ["React"] });
    await createOpportunity(ana, oppInput(`project:${project.id}`, { skills: ["React"], topics: ["Education"] }));
    await createPost(ana, post("Shipping #react and #python today, #React again"));
    expect(await usage()).toEqual({ education: 3, python: 2, react: 5, typescript: 1 });
    // The deltas match a full recount.
    expect((await reconcileTagUsage()).fixed).toBe(0);

    // Removed links are counted down, kept ones are left alone, new ones counted up.
    await setSkills(ana, ["TypeScript", "Rust"]); // drops React and the Education interest
    await updateProject(ana, project.id, projectInput("study", { tech: ["Python"], topics: [] }));
    expect(await usage()).toEqual({ education: 1, python: 2, react: 3, rust: 1, typescript: 1 });
    // Saving the same tags again changes nothing.
    await setSkills(ana, ["typescript", "Rust"]);
    expect(await usage()).toEqual({ education: 1, python: 2, react: 3, rust: 1, typescript: 1 });
    expect((await reconcileTagUsage()).fixed).toBe(0);
  });

  it("leaves the tag rows alone inside the transaction, and applies the change once after it", async () => {
    const ana = await createUser();
    const changes = new TagUsageChanges();
    await db.$transaction(async (tx) => {
      await setUserTags(ana.id, "SKILL", ["Go", "Rust"], tx, changes);
      expect(await tx.userTag.count({ where: { userId: ana.id } })).toBe(2);
      expect(await tx.tag.findMany({ select: { usageCount: true } })).toEqual([{ usageCount: 0 }, { usageCount: 0 }]);
    });
    expect([...changes.pending().values()]).toEqual([1, 1]);
    await changes.apply();
    await changes.apply(); // a second apply is a no-op
    expect(await usage()).toEqual({ go: 1, rust: 1 });

    // A rolled-back transaction leaves no change to apply (the services only apply after a commit).
    const rolledBack = new TagUsageChanges();
    await expect(
      db.$transaction(async (tx) => {
        await setUserTags(ana.id, "SKILL", ["Zig"], tx, rolledBack);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await db.userTag.count({ where: { userId: ana.id } })).toBe(2);
    expect(await usage()).toEqual({ go: 1, rust: 1 }); // the new tag rolled back too
  });

  it("stays exact when the same tags are rewritten concurrently", async () => {
    const ana = await createUser();
    await setSkills(ana, ["React"]);
    // Two requests replace React with Rust at once: only one of them really removes and adds a link.
    const changes = [new TagUsageChanges(), new TagUsageChanges()];
    await Promise.all(changes.map((c) => db.$transaction((tx) => setUserTags(ana.id, "SKILL", ["Rust"], tx, c))));
    await Promise.all(changes.map((c) => c.apply()));
    expect(await usage()).toEqual({ react: 0, rust: 1 });

    // Many posts with the same hashtag at once.
    const authors = [];
    for (let i = 0; i < 5; i++) authors.push(await createUser());
    await Promise.all(authors.map((a) => createPost(a, post("Hello #hackathon #rust"))));
    expect(await usage()).toEqual({ hackathon: 5, react: 0, rust: 6 });
  });

  it("logs, rather than throws, when the counts cannot be updated", async () => {
    const ana = await createUser();
    const go = await db.tag.create({ data: { slug: "go", name: "Go" } });
    await db.userTag.create({ data: { userId: ana.id, tagId: go.id, kind: "SKILL" } });
    const changes = new TagUsageChanges();
    changes.add([go.id], 1);
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    vi.spyOn(db, "$queryRaw").mockRejectedValueOnce(new Error("connection lost"));
    await expect(changes.apply()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith("tags.usage_update_failed", expect.objectContaining({ tags: 1 }));
    vi.restoreAllMocks();
    expect(await usage()).toEqual({ go: 0 });
    // The reconciliation repairs it.
    expect(await reconcileTagUsage()).toEqual({ checked: 1, fixed: 1, skipped: 0 });
    expect(await usage()).toEqual({ go: 1 });
  });

  it("warns when a decrement would take a count below zero, and stops at zero", async () => {
    const tags = await Promise.all(["go", "rust"].map((slug) => db.tag.create({ data: { slug, name: slug, usageCount: 1 } })));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const changes = new TagUsageChanges();
    changes.add([tags[0]!.id, tags[1]!.id], -1);
    changes.add([tags[0]!.id], -1); // go: 1 - 2 drifted below zero
    await changes.apply();
    expect(await usage()).toEqual({ go: 0, rust: 0 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("tags.usage_clamped", { tags: [{ id: tags[0]!.id, before: 1, delta: -2 }] });
  });

  it("never deadlocks when concurrent applies touch the same tags in opposite orders", async () => {
    const tags = [];
    for (let i = 0; i < 20; i++) tags.push(await db.tag.create({ data: { slug: `tag-${String(i).padStart(2, "0")}`, name: `Tag ${i}` } }));
    const ids = tags.map((t) => t.id);
    const error = vi.spyOn(logger, "error");
    const rounds = 10;
    for (let r = 0; r < rounds; r++) {
      const forward = new TagUsageChanges();
      const backward = new TagUsageChanges();
      forward.add(ids, 1);
      backward.add([...ids].reverse(), 1);
      await Promise.all([forward.apply(), backward.apply()]);
    }
    // apply() swallows errors, so a deadlock would show up as a logged failure and a lost increment.
    expect(error).not.toHaveBeenCalled();
    expect(new Set(Object.values(await usage()))).toEqual(new Set([2 * rounds]));
  });

  it("reconciles drift, including links removed by cascades, in chunks", async () => {
    const ana = await createUser();
    const bea = await createUser();
    await setSkills(ana, ["React", "Go"]);
    await setSkills(bea, ["React"]);
    await createPost(ana, post("Learning #rust"));
    await db.$executeRaw`UPDATE "Tag" SET "usageCount" = 9 WHERE slug = 'go'`;
    // Account deletion removes ana's skills and posts without adjusting the counts.
    await deleteAccount(ana, "correct horse battery");
    expect(await usage()).toEqual({ go: 9, react: 2, rust: 1 });

    expect(await reconcileTagUsage({ chunkSize: 2 })).toEqual({ checked: 3, fixed: 3, skipped: 0 });
    expect(await usage()).toEqual({ go: 0, react: 1, rust: 0 });
    expect(await reconcileTagUsage()).toEqual({ checked: 3, fixed: 0, skipped: 0 });
  });

  it("skips tags another transaction has locked, and fixes them on the next run", async () => {
    const ana = await createUser();
    await setSkills(ana, ["Go"]);
    await db.$executeRaw`UPDATE "Tag" SET "usageCount" = 5`;
    let locked!: () => void;
    let release!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const released = new Promise<void>((r) => (release = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Tag" FOR UPDATE`;
        locked();
        await released;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    expect(await reconcileTagUsage()).toEqual({ checked: 0, fixed: 0, skipped: 1 });
    release();
    await holder;
    expect(await reconcileTagUsage()).toEqual({ checked: 1, fixed: 1, skipped: 0 });
    expect(await usage()).toEqual({ go: 1 });
  });

  it("is reconciled daily", () => {
    expect(SCHEDULE.find((t) => t.name === "reconcile-tag-usage")?.everyMs).toBe(24 * 60 * 60_000);
  });
});
