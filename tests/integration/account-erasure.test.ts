import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { authenticate } from "@/server/auth/service";
import { audit } from "@/server/audit";
import { fileReport } from "@/server/moderation";
import { createOrganization } from "@/server/organizations";
import { addComment, createPost, getPost, toggleLike } from "@/server/posts";
import { storeImage } from "@/server/uploads";
import { syntheticPortrait } from "../fixtures/portrait";
import { updateProfile } from "@/server/profiles";
import { getStorage } from "@/server/storage";
import { searchPosts } from "@/server/search";
import { createUser, deleteAccountNow, drainJobs, resetDb, type TestUser } from "../helpers";
import { at } from "@/lib/invariant";

const PASSWORD = "correct horse battery";
const IP = "203.0.113.77";

let seq = 0;
/** An uploaded image as `storeImage` leaves it: a file in the storage and its MediaAsset row. */
async function upload(owner: TestUser, sourceKey?: string) {
  seq += 1;
  const key = `2026/erasure-test-${String(seq).padStart(4, "0")}-${Math.random().toString(36).slice(2, 10)}.webp`;
  await getStorage().put(key, Buffer.from(`image ${key}`), { contentType: "image/webp" });
  if (sourceKey) await getStorage().put(sourceKey, Buffer.from("original"), { contentType: "image/webp" });
  await db.mediaAsset.create({ data: { ownerId: owner.id, key, sourceKey: sourceKey ?? null, mimeType: "image/webp", sizeBytes: 10 } });
  return key;
}

const exists = async (key: string) => (await getStorage().stat(key)) !== null;

/** Foreign-key columns that point at "User".id, from the catalog (so a new table is scanned too). */
async function userColumns() {
  return db.$queryRaw<{ table: string; column: string }[]>`
    SELECT cl.relname AS table, a.attname AS column
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
    WHERE c.contype = 'f' AND c.confrelid = '"User"'::regclass`;
}

/** Tables (with row counts) in which some row, cast to text, contains `needle`. */
async function tablesContaining(needle: string) {
  const tables = await db.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  const hits: Record<string, number> = {};
  for (const { tablename } of tables) {
    const { n } = at(await db.$queryRawUnsafe<{ n: number }[]>(
      `SELECT COUNT(*)::int AS n FROM "public"."${tablename}" t WHERE strpos(lower(t::text), lower($1)) > 0`,
      needle,
    ), 0);
    if (n > 0) hits[tablename] = n;
  }
  return hits;
}

describe("account deletion erases personal data (PRIV-02)", () => {
  beforeEach(resetDb);
  afterEach(() => vi.restoreAllMocks());

  it("leaves nothing that identifies the member in any table, and keeps other members' data intact", async () => {
    const dora = await createUser({ username: "erasedora", name: "Dora Erasmus" });
    const bruno = await createUser({ username: "keepbruno" });
    const carla = await createUser({ username: "keepcarla" });

    // Uploads: a profile photo (with its private original), a personal post image, an org logo, an org post image.
    const original = `2026/erasure-original-${Math.random().toString(36).slice(2, 12)}.webp`;
    const avatarKey = await upload(dora, original);
    const personalImage = await upload(dora);
    const logoKey = await upload(dora);
    const orgImage = await upload(dora);
    const strayUpload = await upload(dora);
    const p = await db.profile.findUniqueOrThrow({ where: { userId: dora.id } });
    await updateProfile(dora, {
      displayName: p.displayName, languages: [], links: [], availability: [], preferredWorkModes: [], preferredCollabs: [], skills: [], interests: [], avatarKey,
    });

    // An organization Dora owns, with Bruno as admin (he inherits it), and posts as the org and as herself.
    const org = await createOrganization(dora, { name: "Erasure Org", slug: "erasure-org", type: "COMPANY", tags: [], logoKey });
    await db.organizationMember.create({ data: { organizationId: org.id, userId: bruno.id, role: "ADMIN" } });
    const orgPost = await createPost(dora, { actingAs: `org:${org.id}`, type: "TEXT", body: "Org news", imageKeys: [orgImage] });
    const personal = await createPost(dora, { actingAs: "user", type: "TEXT", body: "My own thoughts", imageKeys: [personalImage] });

    // Engagement on Bruno's post: a like, a comment with Carla's reply, a share; a mention of Dora by Bruno.
    const brunoPost = await createPost(bruno, { actingAs: "user", type: "TEXT", body: "Hello @erasedora", imageKeys: [] });
    await toggleLike(dora, brunoPost.id);
    const doraComment = await addComment(dora, { postId: brunoPost.id, body: "Dora was here" });
    const carlaReply = await addComment(carla, { postId: brunoPost.id, parentId: doraComment.id, body: "Reply to Dora" });
    await createPost(dora, { actingAs: "user", type: "TEXT", body: "", repostOfId: brunoPost.id, imageKeys: [] });
    const orgShare = await createPost(dora, { actingAs: `org:${org.id}`, type: "TEXT", body: "Worth reading", repostOfId: brunoPost.id, imageKeys: [] });
    await toggleLike(carla, orgPost.id);
    expect(await db.post.findUniqueOrThrow({ where: { id: brunoPost.id } })).toMatchObject({ likeCount: 1, commentCount: 2, shareCount: 2 });

    // Traces: a sign-in from a known IP, a failed sign-in for her address, reports by and about her, emails.
    await authenticate(dora.email, PASSWORD, { ip: IP });
    await expect(authenticate(dora.email, "wrong password", { ip: IP })).rejects.toThrow();
    await audit({ actorId: dora.id, action: "test.event", entityType: "User", entityId: dora.id, ip: IP });
    // Moderation decisions are logged with the report's target type (uppercase).
    await audit({ actorId: bruno.id, action: "moderation.dismiss", entityType: "USER", entityId: dora.id, ip: IP });
    await fileReport(dora, { targetType: "POST", targetId: brunoPost.id, reason: "SPAM", details: "Dora's private complaint text" });
    await fileReport(bruno, { targetType: "USER", targetId: dora.id, reason: "SPAM", details: "Complaint naming Dora Erasmus" });
    await db.emailOutbox.create({ data: { to: dora.email, kind: "password-changed", userId: dora.id, subject: "s", text: "Hi Dora Erasmus" } });
    await drainJobs();
    expect(await db.mention.count({ where: { userId: dora.id } })).toBe(1);
    expect(await db.notification.count({ where: { actorId: dora.id } })).toBeGreaterThan(0);

    await deleteAccountNow(dora, PASSWORD);
    // Files are erased by background jobs (written in the deletion transaction).
    expect(await db.job.count({ where: { type: "erase-media", status: "PENDING" } })).toBeGreaterThan(0);
    await drainJobs();

    // Files and MediaAsset rows: everything personal is gone; what the org still shows stays, ownerless.
    for (const key of [avatarKey, original, personalImage, strayUpload]) expect(await exists(key)).toBe(false);
    for (const key of [logoKey, orgImage]) expect(await exists(key)).toBe(true);
    expect(await db.mediaAsset.findMany({ where: { key: { in: [logoKey, orgImage] } }, select: { ownerId: true } })).toEqual([{ ownerId: null }, { ownerId: null }]);
    expect(await db.mediaAsset.count({ where: { key: { in: [avatarKey, personalImage, strayUpload] } } })).toBe(0);

    // The org's posts stay with the org on the anonymous tombstone (not credited to its new owner) and
    // stay visible; the personal post is gone.
    for (const id of [orgPost.id, orgShare.id]) {
      expect(await db.post.findUnique({ where: { id }, select: { authorId: true, organizationId: true } })).toEqual({ authorId: dora.id, organizationId: org.id });
    }
    expect(await getPost(null, orgPost.id)).toMatchObject({ likeCount: 1, author: { status: "DELETED", profile: null } });
    // Full-text search (raw SQL visibility) finds the org's post too; the personal one is gone.
    expect((await searchPosts(null, { q: "news" })).items.map((p) => p.id)).toEqual([orgPost.id]);
    expect((await searchPosts(null, { q: "thoughts" })).items).toEqual([]);
    expect(await db.post.findUnique({ where: { id: personal.id } })).toBeNull();
    expect(await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: org.id, userId: bruno.id } } })).toMatchObject({ role: "OWNER" });

    // Counters of Bruno's post are right (the org's share still counts), and Carla's reply survives as a top-level comment.
    expect(await db.post.findUniqueOrThrow({ where: { id: brunoPost.id } })).toMatchObject({ likeCount: 0, commentCount: 1, shareCount: 1 });
    expect(await db.comment.findUnique({ where: { id: carlaReply.id } })).toMatchObject({ parentId: null, status: "PUBLISHED" });

    // Reports stay for moderation, without their free text.
    expect(await db.report.findMany({ select: { details: true } })).toEqual([{ details: null }, { details: null }]);

    // Scan every column that references a user: only anonymous tombstone links may remain.
    const remaining: string[] = [];
    for (const { table, column } of await userColumns()) {
      const { n } = at(await db.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM "public"."${table}" WHERE "${column}" = $1`, dora.id), 0);
      if (n > 0) remaining.push(`${table}.${column}`);
    }
    // Audit entries (the security record, without IPs), the report she filed (without its text), the
    // org she created and the org's posts keep pointing at the anonymous tombstone.
    expect(remaining.sort()).toEqual(["AuditLog.actorId", "Organization.createdById", "Post.authorId", "Report.reporterId"]);
    expect(await db.mediaAsset.count({ where: { ownerId: dora.id } })).toBe(0);

    // Scan every table, row by row, for what identifies her.
    for (const needle of [dora.email, "Dora Erasmus", IP, "Dora's private complaint", "Dora was here", "My own thoughts"]) {
      expect({ needle, hits: await tablesContaining(needle) }).toEqual({ needle, hits: {} });
    }
    // Her old username survives only in the text Bruno wrote (his post, the copy of it kept as moderation
    // evidence on the report she filed (MOD-02), and the finished job that quoted it in his mention
    // notification, purged with DONE jobs); the mention row that resolved it is gone.
    expect(await tablesContaining("erasedora")).toEqual({ Post: 1, Report: 1, Job: 1 });
    expect((await db.report.findFirstOrThrow({ where: { targetId: brunoPost.id }, select: { evidence: true } })).evidence).toMatchObject({ authorId: bruno.id });
    expect(await db.job.count({ where: { type: "notify-mentions", status: "DONE", payload: { path: ["actorId"], equals: bruno.id } } })).toBe(1);
    expect(await db.mention.count({ where: { userId: dora.id } })).toBe(0);
  });

  it("retries file erasure when the storage is down, without blocking the deletion", async () => {
    const dora = await createUser();
    const key = await upload(dora);
    const del = vi.spyOn(getStorage(), "delete").mockRejectedValueOnce(new Error("storage unavailable"));

    await deleteAccountNow(dora, PASSWORD);
    expect(await db.mediaAsset.count({ where: { key } })).toBe(0);
    expect(await drainJobs()).toMatchObject({ failed: 1 });
    expect(await exists(key)).toBe(true);
    const job = await db.job.findFirstOrThrow({ where: { type: "erase-media" } });
    expect(job).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(job.lastError).toContain("storage unavailable");

    // The retry (made due now) succeeds.
    await db.job.update({ where: { id: job.id }, data: { runAt: new Date() } });
    expect(await drainJobs()).toMatchObject({ done: 1 });
    expect(await exists(key)).toBe(false);
    expect(del).toHaveBeenCalledTimes(2);
  });

  it("keeps org posts on the tombstone when the org has no one to inherit it", async () => {
    const dora = await createUser();
    const org = await createOrganization(dora, { name: "Solo Org", slug: "solo-org", type: "COMPANY", tags: [] });
    const post = await createPost(dora, { actingAs: `org:${org.id}`, type: "TEXT", body: "Solo news", imageKeys: [] });
    await deleteAccountNow(dora, PASSWORD);
    expect(await db.organization.findUniqueOrThrow({ where: { id: org.id } })).toMatchObject({ status: "ARCHIVED" });
    expect(await db.post.findUnique({ where: { id: post.id }, select: { authorId: true } })).toEqual({ authorId: dora.id });
    // Hidden with its archived org.
    expect(await getPost(null, post.id)).toBeNull();
  });

  it("resets only the rate-limit counters of the deleted account", async () => {
    const dora = await createUser({ username: "ratedora" });
    // Same suffix (an address ending in hers) and an `_` that a LIKE pattern would treat as a wildcard.
    await db.user.update({ where: { id: dora.id }, data: { email: "b_c@example.test" } });
    const other = await createUser({ username: "rateother" });
    const mine = ["loginAccount:b_c@example.test", "login:b_c@example.test|10.0.0.1", "passwordReset:b_c@example.test|*", `upload:${dora.id}`, `login:sensitive-account|${dora.id}`];
    const theirs = ["loginAccount:ab_c@example.test", "login:ab_c@example.test|10.0.0.1", "login:bxc@example.test|10.0.0.1", "passwordReset:bxc@example.test|*", `upload:${other.id}`, `login:sensitive-account|${other.id}`];
    await db.rateLimit.createMany({ data: [...mine, ...theirs].map((key) => ({ key, count: 3, windowStart: new Date() })) });

    await deleteAccountNow(dora, PASSWORD);
    expect((await db.rateLimit.findMany({ where: { key: { in: [...mine, ...theirs] } }, select: { key: true } })).map((r) => r.key).sort()).toEqual([...theirs].sort());
  });

  it("refuses uploads and likes from an account deleted meanwhile", async () => {
    const dora = await createUser();
    const bruno = await createUser();
    const post = await createPost(bruno, { actingAs: "user", type: "TEXT", body: "Like me", imageKeys: [] });
    await deleteAccountNow(dora, PASSWORD);

    await expect(toggleLike(dora, post.id)).rejects.toThrow();
    expect(await db.post.findUniqueOrThrow({ where: { id: post.id } })).toMatchObject({ likeCount: 0 });
    expect(await db.reaction.count()).toBe(0);

    const put = vi.spyOn(getStorage(), "put");
    const file = new File([new Uint8Array(await syntheticPortrait())], "me.jpg", { type: "image/jpeg" });
    await expect(storeImage(dora, file, "avatar")).rejects.toThrow();
    expect(put).toHaveBeenCalledTimes(1);
    expect(await exists(put.mock.calls[0]![0])).toBe(false);
    expect(await db.mediaAsset.count()).toBe(0);
  });
});
