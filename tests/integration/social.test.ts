import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  areConnected, blockUser, cancelConnectionRequest, connectionCount, follow, listConnectionRequests, listConnections,
  listFollowers, listFollowing, mutualConnections, pair, removeConnection, respondToConnectionRequest, respondToFollowRequest, sendConnectionRequest, unfollow,
} from "@/server/social/graph";
import { addComment, createPost, deletePost, getPost, listComments, toggleLike, toggleSave, listSavedPosts } from "@/server/posts";
import { getFeed } from "@/server/feed";
import { createProject } from "@/server/projects";
import { canMessage } from "@/server/messaging";
import { getPublicProfile } from "@/server/profiles";
import { fileReport, resolveReport } from "@/server/moderation";
import { createUser, resetDb, setSkills, viewerOf } from "../helpers";
import { createOpportunity } from "@/server/opportunities";

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });

describe("Scenario D: connections and follows", () => {
  beforeEach(resetDb);

  it("handles requests, duplicates, mirrored requests and removal", async () => {
    const a = await createUser({ username: "anna" });
    const b = await createUser({ username: "ben" });
    const c = await createUser({ username: "cleo" });
    await sendConnectionRequest(a, b.id, "Hi Ben!");
    await expect(sendConnectionRequest(a, b.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await listConnectionRequests(b)).incoming[0].user.username).toBe("anna");
    expect(await db.notification.count({ where: { userId: b.id, type: "CONNECTION_REQUEST" } })).toBe(1);
    await expect(respondToConnectionRequest(a, b.id, true)).rejects.toMatchObject({ code: "NOT_FOUND" }); // requester can't accept
    await respondToConnectionRequest(b, a.id, true);
    expect(await areConnected(a.id, b.id)).toBe(true);
    expect(await db.connection.count()).toBe(1);

    // Mirrored pending request becomes an acceptance instead of a contradiction.
    await sendConnectionRequest(c, a.id);
    const r = await sendConnectionRequest(a, c.id);
    expect(r.status).toBe("accepted");
    expect((await mutualConnections(b.id, c.id)).count).toBe(1);

    await removeConnection(a, b.id);
    expect(await areConnected(a.id, b.id)).toBe(false);
    await sendConnectionRequest(a, b.id);
    await cancelConnectionRequest(a, b.id);
    expect(await db.connection.count({ where: { status: "PENDING" } })).toBe(0);
    // Declined requests have a cooldown for the requester.
    await sendConnectionRequest(a, b.id);
    await respondToConnectionRequest(b, a.id, false);
    await expect(sendConnectionRequest(a, b.id)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(sendConnectionRequest(a, a.id)).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("follows people, projects and orgs, with approval when required", async () => {
    const a = await createUser();
    const b = await createUser();
    await follow(a, { userId: b.id });
    expect(await follow(a, { userId: b.id })).toBe("ACTIVE"); // idempotent
    expect(await db.follow.count()).toBe(1);
    await unfollow(a, { userId: b.id });
    await db.profile.update({ where: { userId: b.id }, data: { followApproval: true } });
    expect(await follow(a, { userId: b.id })).toBe("PENDING");
    await respondToFollowRequest(b, a.id, true);
    expect((await db.follow.findFirst({ where: { followerId: a.id } }))?.status).toBe("ACTIVE");
    const p = await createProject(b, { name: "Proj", slug: "proj-x", summary: "A followable project summary", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await follow(a, { projectId: p.id });
    expect(await db.follow.count({ where: { followerId: a.id } })).toBe(2);
  });

  it("blocking removes relationships and hides profiles and messaging", async () => {
    const a = await createUser({ username: "blocker" });
    const b = await createUser({ username: "blocked" });
    await sendConnectionRequest(a, b.id);
    await respondToConnectionRequest(b, a.id, true);
    await follow(b, { userId: a.id });
    await blockUser(a, b.id);
    expect(await areConnected(a.id, b.id)).toBe(false);
    expect(await db.follow.count()).toBe(0);
    expect(await getPublicProfile(viewerOf(b), "blocker")).toBeNull();
    expect(await canMessage(b.id, a.id)).toMatchObject({ allowed: false });
    await expect(sendConnectionRequest(b, a.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("network lists", () => {
  beforeEach(resetDb);

  const connect = (a: { id: string }, b: { id: string }) =>
    db.connection.create({ data: { ...pair(a.id, b.id), requesterId: a.id, status: "ACCEPTED" } });

  it("pages connections by display name with a keyset cursor", async () => {
    const owner = await createUser({ name: "Owner" });
    const names = ["Zoe", "adam", "Bea", "Carl", "Bea", "Dana", "Eli"];
    const others = [];
    for (const name of names) {
      const u = await createUser({ name });
      await connect(owner, u);
      others.push(u);
    }
    // Inactive members and pending requests are not listed.
    await db.user.update({ where: { id: others[6].id }, data: { status: "SUSPENDED" } });
    const pending = await createUser({ name: "Aaron" });
    await db.connection.create({ data: { ...pair(owner.id, pending.id), requesterId: pending.id } });

    const expected = (await db.profile.findMany({
      where: { userId: { in: others.slice(0, 6).map((u) => u.id) } },
      orderBy: [{ displayName: "asc" }, { userId: "asc" }],
      select: { userId: true },
    })).map((p) => p.userId);

    const seen: string[] = [];
    let after: string | undefined;
    for (let i = 0; i < 5; i++) {
      const page = await listConnections(owner.id, { viewerId: owner.id, after, take: 2 });
      expect(page).not.toBeNull();
      seen.push(...page!.items.map((u) => u.id));
      if (!page!.nextCursor) break;
      after = page!.nextCursor;
    }
    expect(seen).toEqual(expected);
    expect(await connectionCount(owner.id)).toBe(6); // matches the listed members: no pending or inactive ones

    // A garbled cursor starts from the top instead of failing.
    const first = await listConnections(owner.id, { viewerId: owner.id, after: "not-a-cursor", take: 2 });
    expect(first!.items.map((u) => u.id)).toEqual(expected.slice(0, 2));
  });

  it("computes mutual connections in SQL", async () => {
    const [a, b, m1, m2, m3, onlyA] = await Promise.all(["A", "B", "Mia", "Leo", "Kai", "Solo"].map((name) => createUser({ name })));
    for (const m of [m1, m2, m3]) {
      await connect(a, m);
      await connect(b, m);
    }
    await connect(a, onlyA);
    await db.user.update({ where: { id: m3.id }, data: { status: "SUSPENDED" } });
    const r = await mutualConnections(a.id, b.id, 1);
    expect(r.count).toBe(2);
    expect(r.users.map((u) => u.id)).toEqual([m2.id]); // "Leo" before "Mia"
    expect(await mutualConnections(a.id, a.id)).toEqual({ count: 0, users: [] });
    expect((await mutualConnections(a.id, onlyA.id)).count).toBe(0);
  });

  it("hides members blocked either way with the viewer, but not from the owner", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    const blockedByViewer = await createUser();
    const blockerOfViewer = await createUser();
    const friend = await createUser();
    for (const u of [blockedByViewer, blockerOfViewer, friend]) {
      await connect(owner, u);
      await follow(u, { userId: owner.id });
      await follow(owner, { userId: u.id });
    }
    await blockUser(viewer, blockedByViewer.id);
    await blockUser(blockerOfViewer, viewer.id);

    const ids = (users: { id: string }[] | null | undefined) => (users ?? []).map((u) => u.id).sort();
    const followingIds = (rows: Awaited<ReturnType<typeof listFollowing>>) => ids((rows ?? []).flatMap((r) => (r.user ? [r.user] : [])));
    const all = ids([blockedByViewer, blockerOfViewer, friend]);

    expect(ids((await listConnections(owner.id, { viewerId: viewer.id }))?.items)).toEqual([friend.id]);
    expect(ids(await listFollowers(owner.id, { viewerId: viewer.id }))).toEqual([friend.id]);
    expect(followingIds(await listFollowing(owner.id, { viewerId: viewer.id }))).toEqual([friend.id]);

    expect(ids((await listConnections(owner.id, { viewerId: owner.id }))?.items)).toEqual(all);
    expect(ids(await listFollowers(owner.id, { viewerId: owner.id }))).toEqual(all);
    expect(followingIds(await listFollowing(owner.id, { viewerId: owner.id }))).toEqual(all);
    expect(ids((await listConnections(owner.id, { viewerId: null }))?.items)).toEqual(all);

    // Followed projects and organizations are unaffected by the block filter.
    const project = await createProject(owner, { name: "Hive", slug: "hive-net", summary: "A project the owner follows", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await follow(owner, { projectId: project.id });
    const rows = await listFollowing(owner.id, { viewerId: viewer.id });
    expect(rows?.some((r) => r.project?.id === project.id)).toBe(true);

    // A blocked viewer can't see the owner's network at all.
    await blockUser(owner, viewer.id);
    expect(await listConnections(owner.id, { viewerId: viewer.id })).toBeNull();
    expect(await listFollowers(owner.id, { viewerId: viewer.id })).toBeNull();
    expect(await listFollowing(owner.id, { viewerId: viewer.id })).toBeNull();
  });

  it("enforces the owner's network visibility in the service", async () => {
    const owner = await createUser();
    const connected = await createUser();
    const stranger = await createUser();
    await connect(owner, connected);
    const lists = (viewerId: string | null) =>
      Promise.all([
        listConnections(owner.id, { viewerId }),
        listFollowers(owner.id, { viewerId }),
        listFollowing(owner.id, { viewerId }),
      ]).then((r) => r.map((x) => x !== null));
    const setting = (data: { connectionsVisible?: "EVERYONE" | "CONNECTIONS" | "ONLY_ME"; visibility?: "PUBLIC" | "MEMBERS" }) =>
      db.profile.update({ where: { userId: owner.id }, data });

    expect(await lists(null)).toEqual([true, true, true]);
    expect(await lists(stranger.id)).toEqual([true, true, true]);

    await setting({ connectionsVisible: "CONNECTIONS" });
    expect(await lists(null)).toEqual([false, false, false]);
    expect(await lists(stranger.id)).toEqual([false, false, false]);
    expect(await lists(connected.id)).toEqual([true, true, true]);
    expect(await lists(owner.id)).toEqual([true, true, true]);

    await setting({ connectionsVisible: "ONLY_ME" });
    expect(await lists(connected.id)).toEqual([false, false, false]);
    expect(await lists(owner.id)).toEqual([true, true, true]);
    // The profile hides the counts of lists it shows as private.
    const seen = await getPublicProfile(viewerOf(connected), owner.username);
    expect(seen && !seen.restricted && [seen.connectionCount, seen.followerCount, seen.followingCount]).toEqual([null, null, null]);

    // Members-only profiles hide the network from signed-out visitors.
    await setting({ connectionsVisible: "EVERYONE", visibility: "MEMBERS" });
    expect(await lists(null)).toEqual([false, false, false]);
    expect(await lists(stranger.id)).toEqual([true, true, true]);

    // Inactive owners have no visible network.
    await db.user.update({ where: { id: owner.id }, data: { status: "SUSPENDED" } });
    expect(await lists(stranger.id)).toEqual([false, false, false]);
  });
});

describe("Scenario F: posts and interactions", () => {
  beforeEach(resetDb);

  it("publishes as a project with mentions, likes, comments, replies and shares", async () => {
    const owner = await createUser({ username: "owner" });
    const ana = await createUser({ username: "ana" });
    const bea = await createUser({ username: "bea" });
    const p = await createProject(owner, { name: "Orbit", slug: "orbit", summary: "Satellite data made simple", category: "RESEARCH", stage: "MVP", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await follow(bea, { projectId: p.id });
    await expect(createPost(ana, post("not mine", { actingAs: `project:${p.id}` }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    const update = await createPost(owner, post("v2 is live! Thanks @ana for testing #Launch #AI", { actingAs: `project:${p.id}`, type: "PROJECT_UPDATE" }));
    expect(await db.notification.count({ where: { userId: ana.id, type: "MENTION" } })).toBe(1);
    expect(await db.notification.count({ where: { userId: bea.id, type: "ENTITY_UPDATE" } })).toBe(1);
    expect(await db.postTag.count({ where: { postId: update.id } })).toBe(2);

    // Likes are idempotent toggles with consistent counters.
    await toggleLike(ana, update.id);
    await toggleLike(bea, update.id);
    await toggleLike(bea, update.id);
    expect((await db.post.findUnique({ where: { id: update.id } }))?.likeCount).toBe(1);

    const c1 = await addComment(ana, { postId: update.id, body: "Congrats! cc @bea" });
    const reply = await addComment(bea, { postId: update.id, parentId: c1.id, body: "Agreed!" });
    const nested = await addComment(owner, { postId: update.id, parentId: reply.id, body: "Thank you both" });
    expect(nested.parentId).toBe(c1.id); // one-level threading
    const thread = await listComments(viewerOf(owner), update.id);
    expect(thread).toHaveLength(1);
    expect(thread[0].replies).toHaveLength(2);
    expect(await db.notification.count({ where: { userId: ana.id, type: "COMMENT_REPLY" } })).toBe(2);

    // Share and quote.
    await createPost(bea, post("", { repostOfId: update.id }));
    await expect(createPost(bea, post("", { repostOfId: update.id }))).rejects.toMatchObject({ code: "CONFLICT" });
    await createPost(bea, post("Worth reading", { repostOfId: update.id }));
    const fresh = await getPost(viewerOf(ana), update.id);
    expect(fresh).toMatchObject({ likeCount: 1, commentCount: 3, shareCount: 2, liked: true });

    await toggleSave(ana, update.id);
    expect((await listSavedPosts(viewerOf(ana))).map((x) => x.id)).toEqual([update.id]);

    await expect(deletePost(ana, update.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await deletePost(owner, update.id);
    expect(await getPost(viewerOf(ana), update.id)).toBeNull();
  });

  it("ranks the feed by network, follows and interests", async () => {
    const me = await createUser();
    const friend = await createUser();
    const stranger = await createUser();
    await sendConnectionRequest(me, friend.id);
    await respondToConnectionRequest(friend, me.id, true);
    await createPost(stranger, post("Random thoughts from a stranger"));
    const fp = await createPost(friend, post("Update from my friend"));
    const feed = await getFeed(viewerOf(me));
    expect(feed.items[0].post.id).toBe(fp.id);
    expect(feed.items[0].reason).toBe("From your network");
    expect(feed.items).toHaveLength(2);
    const latest = await getFeed(viewerOf(me), { mode: "latest" });
    expect(latest.items.map((i) => i.post.id)).toEqual([fp.id]);
  });

  it("puts opportunities and posts that match the viewer's profile tags first in For you", async () => {
    const me = await createUser();
    const friend = await createUser();
    const stranger = await createUser();
    await setSkills(me, ["React", "TypeScript"], { interests: ["Education"] });
    await sendConnectionRequest(me, friend.id);
    await respondToConnectionRequest(friend, me.id, true);

    const unrelated = await createPost(stranger, post("Weekend hiking photos #outdoors"));
    const interestPost = await createPost(stranger, post("Notes on teaching kids to code #education"));
    const skillPost = await createPost(stranger, post("Tips for typing component props #typescript #react"));
    const friendPost = await createPost(friend, post("Update from my friend"));
    const opp = await createOpportunity(stranger, {
      owner: "user", position: "frontend-developer", title: "Frontend developer for a study app",
      description: "Help us build the web interface in React and TypeScript. Beginners welcome.",
      category: "ENGINEERING", collaborationType: "VOLUNTEER", workMode: "REMOTE", compensationType: "NONE",
      skills: ["React", "TypeScript"], topics: ["Education"], publish: true,
    });

    const feed = await getFeed(viewerOf(me));
    const order = feed.items.map((i) => i.post.id);
    const oppPost = feed.items.find((i) => i.post.opportunity?.id === opp.id)!;
    // Matching opportunity, then a post with two matching skills, then the network, then an
    // interest match; unrelated posts from strangers come last.
    expect(order[0]).toBe(oppPost.post.id);
    expect(oppPost.reason).toMatch(/^Matches your skills: (React|TypeScript), (React|TypeScript)$/);
    expect(order.indexOf(skillPost.id)).toBeLessThan(order.indexOf(friendPost.id));
    expect(order.indexOf(friendPost.id)).toBeLessThan(order.indexOf(interestPost.id));
    expect(feed.items.find((i) => i.post.id === interestPost.id)!.reason).toBe("Related to your interests: Education");
    expect(order.at(-1)).toBe(unrelated.id);
  });

  it("moderation removes reported content from public access", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const mod = await createUser({ role: "MODERATOR" });
    const p = await createPost(author, post("spammy spam"));
    const r = await fileReport(reporter, { targetType: "POST", targetId: p.id, reason: "SPAM" });
    await expect(fileReport(reporter, { targetType: "POST", targetId: p.id, reason: "SPAM" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(resolveReport(reporter, r.id, "remove_content")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await resolveReport(mod, r.id, "remove_content", "spam");
    expect(await getPost(viewerOf(reporter), p.id)).toBeNull();
    expect(await db.auditLog.count({ where: { action: "moderation.remove_content" } })).toBe(1);
  });
});
