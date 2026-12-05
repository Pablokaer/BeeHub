import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { blockUser } from "@/server/social/graph";
import { createPost, deletePost, listPostsFor, visiblePostWhere } from "@/server/posts";
import { createProject } from "@/server/projects";
import { searchPosts } from "@/server/search";
import { createUser, resetDb, viewerOf } from "../helpers";
import { required } from "@/lib/invariant";

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });
const ids = (r: { items: { id: string }[] }) => r.items.map((p) => p.id);
const vector = async (postId: string) =>
  (await db.$queryRaw<{ v: string }[]>`SELECT "searchVector"::text AS v FROM "Post" WHERE id = ${postId}`)[0]?.v ?? "";

describe("PERF-01: full-text post search and indexed tag pages", () => {
  beforeEach(resetDb);

  it("keeps the weighted search vector current through the triggers", async () => {
    const ana = await createUser();
    const p = await createPost(ana, post("Shipping the satellite dashboard #DataViz"));
    // Tag names weigh A, body words B.
    expect(await vector(p.id)).toMatch(/'dataviz':\d+A/);
    expect(await vector(p.id)).toMatch(/'satellite':\d+B/);

    await db.post.update({ where: { id: p.id }, data: { body: "Rewritten about rockets #DataViz" } });
    expect(await vector(p.id)).not.toContain("satellite");
    expect(await vector(p.id)).toContain("'rockets'");

    // Removing the tag rebuilds the document (the body still mentions it, so it stays as B only).
    await db.postTag.deleteMany({ where: { postId: p.id } });
    expect(await vector(p.id)).toMatch(/'dataviz':\d+B/);
    expect(await vector(p.id)).not.toMatch(/\d+A/);

    // PostTag.createdAt is copied from the post, whatever the client sends.
    const tagged = await createPost(ana, post("Another one #Rust"));
    const row = await db.postTag.findFirstOrThrow({ where: { postId: tagged.id } });
    expect(row.createdAt.getTime()).toBe(tagged.createdAt.getTime());
  });

  it("matches whole words with websearch syntax, newest first, with has-more pages", async () => {
    const ana = await createUser();
    const a = await createPost(ana, post("Looking for a React developer for our climate app"));
    const b = await createPost(ana, post("Climate data pipeline in Rust #OpenSource"));
    const c = await createPost(ana, post("Weekend hike photos"));

    expect(ids(await searchPosts(null, { q: "climate" }))).toEqual([b.id, a.id]);
    expect(ids(await searchPosts(null, { q: "CLIMATE react" }))).toEqual([a.id]);
    expect(ids(await searchPosts(null, { q: "climate -rust" }))).toEqual([a.id]);
    expect(ids(await searchPosts(null, { q: "hike or rust" }))).toEqual([c.id, b.id]);
    expect(ids(await searchPosts(null, { q: '"data pipeline"' }))).toEqual([b.id]);
    expect(ids(await searchPosts(null, { q: '"pipeline data"' }))).toEqual([]);
    // Tag names are part of the document.
    expect(ids(await searchPosts(null, { q: "opensource" }))).toEqual([b.id]);
    // Terms shorter than two characters mean "no text filter", as before.
    expect((await searchPosts(null, { q: " a " })).items).toHaveLength(3);

    const all = await searchPosts(null, {});
    expect(ids(all)).toEqual([c.id, b.id, a.id]);
    expect(all).toMatchObject({ page: 1, hasMore: false });
    expect(all.nextCursor).toBeNull();
  });

  it("finds posts by tag slug words, not only tag names", async () => {
    const ana = await createUser();
    const p = await createPost(ana, post("Shipped it with #NextJS today"));
    expect(await db.postTag.count({ where: { postId: p.id, tag: { slug: "next-js" } } })).toBe(1);
    expect(ids(await searchPosts(null, { q: "nextjs" }))).toEqual([p.id]);
    expect(ids(await searchPosts(null, { q: "js" }))).toEqual([p.id]);
    expect(ids(await searchPosts(null, { q: "next-js" }))).toEqual([p.id]);
    expect(await vector(p.id)).toMatch(/'js':\d+A/);
  });

  it("filters by tag from PostTag and pages tag lists with a keyset cursor", async () => {
    const ana = await createUser();
    const first = await createPost(ana, post("One #Rust"));
    const second = await createPost(ana, post("Two #rust and #go"));
    await createPost(ana, post("Three #go"));
    const fourth = await createPost(ana, post("Four #Rust"));

    const tagged = await searchPosts(null, { tag: "rust" });
    expect(ids(tagged)).toEqual([fourth.id, second.id, first.id]);
    expect(tagged.hasMore).toBe(false);
    expect(ids(await searchPosts(null, { tag: "rust", q: "two" }))).toEqual([second.id]);
    expect((await searchPosts(null, { tag: "!!" })).items).toEqual([]);
    expect((await searchPosts(null, { tag: "unknown" })).items).toEqual([]);

    const page1 = await listPostsFor(null, { tagSlug: "rust" }, { take: 2 });
    expect(page1.items.map((p) => p.id)).toEqual([fourth.id, second.id]);
    expect(page1.nextCursor).toBe(second.id);
    const page2 = await listPostsFor(null, { tagSlug: "rust" }, { take: 2, cursor: required(page1.nextCursor, "next page cursor") });
    expect(page2.items.map((p) => p.id)).toEqual([first.id]);
    expect(page2.nextCursor).toBeNull();
  });

  it("reports hasMore from one look-ahead row instead of counting every match", async () => {
    const ana = await createUser();
    await db.$executeRaw`INSERT INTO "Post" (id, "authorId", body, "updatedAt")
      SELECT 'bulk' || i, ${ana.id}, 'common words everywhere', now() FROM generate_series(1, 25) i`;
    const r = await searchPosts(null, { q: "common" });
    expect(r).toMatchObject({ page: 1, hasMore: true });
    expect(r.items).toHaveLength(20);
    const last = await searchPosts(null, { q: "common", cursor: required(r.nextCursor, "next page cursor") });
    expect(last).toMatchObject({ page: 2, hasMore: false });
    expect(last.items).toHaveLength(5);
    expect(await searchPosts(null, { q: "common zzqx" })).toMatchObject({ items: [], hasMore: false });

    // The tag path seeks on PostTag ("createdAt", "postId"); every bulk row shares one createdAt, so only the id tiebreak splits them.
    const tag = await db.tag.create({ data: { slug: "bulky", name: "bulky" } });
    await db.$executeRaw`INSERT INTO "PostTag" ("postId", "tagId") SELECT id, ${tag.id} FROM "Post" WHERE id LIKE 'bulk%'`;
    const t1 = await searchPosts(null, { tag: "bulky" });
    const t2 = await searchPosts(null, { tag: "bulky", cursor: required(t1.nextCursor, "next page cursor") });
    expect([t1.items.length, t2.items.length, t2.page, t2.nextCursor]).toEqual([20, 5, 2, null]);
    expect(new Set([...ids(t1), ...ids(t2)]).size).toBe(25);
  });

  it("applies the same visibility rules as visiblePostWhere", async () => {
    const viewer = await createUser();
    const ana = await createUser();
    const blocked = await createUser();
    const suspended = await createUser();
    const owner = await createUser();
    const priv = await createProject(owner, { name: "Hidden", slug: "hidden", summary: "Private work", category: "RESEARCH", stage: "MVP", visibility: "PRIVATE", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });

    const visible = await createPost(ana, post("Rocket launch recap #Space"));
    const removed = await createPost(ana, post("Rocket draft #Space"));
    await deletePost(ana, removed.id);
    await createPost(blocked, post("Rocket from a blocked member #Space"));
    await createPost(suspended, post("Rocket from a suspended member #Space"));
    await createPost(owner, post("Rocket inside a private project #Space", { actingAs: `project:${priv.id}` }));
    await createPost(viewer, post("", { repostOfId: visible.id })); // plain shares are not search results
    await blockUser(viewerOf(viewer), blocked.id);
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });

    const expected = async (blockedIds: string[]) =>
      (await db.post.findMany({ where: { AND: [visiblePostWhere(blockedIds), { repostOfId: null }] }, orderBy: { createdAt: "desc" }, select: { id: true } })).map((p) => p.id);

    expect(ids(await searchPosts(viewerOf(viewer), { q: "rocket" }))).toEqual([visible.id]);
    expect(ids(await searchPosts(viewerOf(viewer), { tag: "space" }))).toEqual([visible.id]);
    expect(ids(await searchPosts(viewerOf(viewer), {}))).toEqual(await expected([blocked.id]));
    expect((await listPostsFor(viewerOf(viewer), { tagSlug: "space" })).items.map((p) => p.id)).toEqual([visible.id]);
    // Anonymous visitors are not subject to the viewer's blocks.
    const anon = ids(await searchPosts(null, { q: "rocket" }));
    expect(anon).toEqual((await expected([])).filter((id) => anon.includes(id)));
    expect(anon).toHaveLength(2);
  });
});
