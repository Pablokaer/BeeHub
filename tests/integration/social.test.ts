import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import {
  areConnected, blockUser, cancelConnectionRequest, connectionCount, follow, followerCount, followingCount, listConnectionRequests, listConnections,
  listFollowers, listFollowing, mutualConnections, pair, removeConnection, respondToConnectionRequest, respondToFollowRequest, sendConnectionRequest, unfollow,
} from "@/server/social/graph";
import { addComment, createPost, deletePost, getPost, listComments, toggleLike, toggleSave, listSavedPosts } from "@/server/posts";
import { feedReasonText, getFeed, type FeedReason } from "@/server/feed";
import { feedEn, feedPtBR } from "@/lib/i18n/messages/feed";
import { FEED_CONFIG } from "@/config/feed";
import { createOrganization } from "@/server/organizations";
import { createProject } from "@/server/projects";
import { canMessage } from "@/server/messaging";
import { getPublicProfile } from "@/server/profiles";
import { fileReport, listReports, resolveReport } from "@/server/moderation";
import { createUser, drainJobs, resetDb, setSkills, viewerOf, withRecentTwoFactor } from "../helpers";
import { createOpportunity } from "@/server/opportunities";
import { suggestPeople } from "@/server/matching";
import { required } from "@/lib/invariant";

/** A feed reason as the English page words it. */
const said = (reason: FeedReason | null | undefined) => feedReasonText(reason, feedEn);

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });

describe("Scenario D: connections and follows", () => {
  beforeEach(resetDb);

  it("handles requests, duplicates, mirrored requests and removal", async () => {
    const a = await createUser({ username: "anna" });
    const b = await createUser({ username: "ben" });
    const c = await createUser({ username: "cleo" });
    await sendConnectionRequest(a, b.id, "Hi Ben!");
    await expect(sendConnectionRequest(a, b.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await listConnectionRequests(b)).incoming[0]?.user.username).toBe("anna");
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
    await db.user.update({ where: { id: required(others[6], "seventh connection").id }, data: { status: "SUSPENDED" } });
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
      const page = await listConnections(owner, owner.id, { take: 2, ...(after === undefined ? {} : { after }) });
      expect(page).not.toBeNull();
      if (!page) throw new Error("connections should be listed");
      seen.push(...page.items.map((u) => u.id));
      if (!page.nextCursor) break;
      after = page.nextCursor;
    }
    expect(seen).toEqual(expected);
    expect(await connectionCount(owner.id)).toBe(6); // matches the listed members: no pending or inactive ones

    // A garbled cursor starts from the top instead of failing.
    const first = await listConnections(owner, owner.id, { after: "not-a-cursor", take: 2 });
    expect(first?.items.map((u) => u.id)).toEqual(expected.slice(0, 2));
  });

  it("computes mutual connections in SQL", async () => {
    const [a, b, m1, m2, m3, onlyA] = await Promise.all([
      createUser({ name: "A" }), createUser({ name: "B" }), createUser({ name: "Mia" }),
      createUser({ name: "Leo" }), createUser({ name: "Kai" }), createUser({ name: "Solo" }),
    ]);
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

    expect(ids((await listConnections(viewer, owner.id))?.items)).toEqual([friend.id]);
    expect(ids(await listFollowers(viewer, owner.id))).toEqual([friend.id]);
    expect(followingIds(await listFollowing(viewer, owner.id))).toEqual([friend.id]);

    expect(ids((await listConnections(owner, owner.id))?.items)).toEqual(all);
    expect(ids(await listFollowers(owner, owner.id))).toEqual(all);
    expect(followingIds(await listFollowing(owner, owner.id))).toEqual(all);
    expect(ids((await listConnections(null, owner.id))?.items)).toEqual(all);

    // Followed projects and organizations are unaffected by the block filter.
    const project = await createProject(owner, { name: "Hive", slug: "hive-net", summary: "A project the owner follows", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await follow(owner, { projectId: project.id });
    const rows = await listFollowing(viewer, owner.id);
    expect(rows?.some((r) => r.project?.id === project.id)).toBe(true);

    // A blocked viewer can't see the owner's network at all.
    await blockUser(owner, viewer.id);
    expect(await listConnections(viewer, owner.id)).toBeNull();
    expect(await listFollowers(viewer, owner.id)).toBeNull();
    expect(await listFollowing(viewer, owner.id)).toBeNull();
  });

  it("keeps network counts consistent with the lists each viewer sees, in both block directions", async () => {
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
    const counts = (viewerId: string | null) =>
      Promise.all([connectionCount(owner.id, viewerId), followerCount({ userId: owner.id }, viewerId), followingCount(owner.id, viewerId)]);
    const listed = async (v: { id: string } | null) => [
      (await listConnections(v, owner.id))?.items.length,
      (await listFollowers(v, owner.id))?.length,
      (await listFollowing(v, owner.id))?.length,
    ];

    // A third party only counts what they can see; the owner and signed-out visitors get the full set.
    expect(await counts(viewer.id)).toEqual([1, 1, 1]);
    expect(await listed(viewer)).toEqual([1, 1, 1]);
    expect(await counts(owner.id)).toEqual([3, 3, 3]);
    expect(await listed(owner)).toEqual([3, 3, 3]);
    expect(await counts(null)).toEqual([3, 3, 3]);
    expect(await listed(null)).toEqual([3, 3, 3]);

    // The profile shows the viewer's counts, which match the tabs.
    const asViewer = await getPublicProfile(viewerOf(viewer), owner.username);
    expect(asViewer && !asViewer.restricted && [asViewer.connectionCount, asViewer.followerCount, asViewer.followingCount]).toEqual([1, 1, 1]);
    const asOwner = await getPublicProfile(viewerOf(owner), owner.username);
    expect(asOwner && !asOwner.restricted && [asOwner.connectionCount, asOwner.followerCount, asOwner.followingCount]).toEqual([3, 3, 3]);
    // From the other side of each block, the viewer is the one left out of the count and the list.
    await connect(owner, viewer);
    for (const other of [blockedByViewer, blockerOfViewer]) {
      const seen = await getPublicProfile(viewerOf(other), owner.username);
      expect(seen && !seen.restricted && seen.connectionCount).toBe(3);
      expect(ids((await listConnections(other, owner.id))?.items)).toEqual(ids([blockedByViewer, blockerOfViewer, friend]));
    }
    expect(await connectionCount(owner.id, owner.id)).toBe(4);
  });

  it("counts and lists only active people, organizations and public projects someone follows", async () => {
    const owner = await createUser();
    const viewer = await createUser();
    const [active, suspended] = await Promise.all([createUser(), createUser()]);
    await follow(owner, { userId: active.id });
    await follow(owner, { userId: suspended.id });
    await follow(suspended, { userId: owner.id });
    const project = await createProject(active, { name: "Comb", slug: "comb-net", summary: "A project that gets archived", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await follow(owner, { projectId: project.id });
    await db.user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED" } });
    await db.project.update({ where: { id: project.id }, data: { status: "ARCHIVED" } });

    for (const v of [viewer, owner]) {
      const following = await listFollowing(v, owner.id);
      expect(following?.map((r) => r.user?.id ?? r.project?.id)).toEqual([active.id]);
      expect(await followingCount(owner.id, v.id)).toBe(1);
      expect(await listFollowers(v, owner.id)).toEqual([]);
      expect(await followerCount({ userId: owner.id }, v.id)).toBe(0);
    }
  });

  it("never counts or shows a member blocked with either side as a mutual connection", async () => {
    const [a, b, shared, blockedByA, blockerOfA, blockedByB] = await Promise.all([
      createUser({ name: "A" }), createUser({ name: "B" }), createUser({ name: "Shared" }),
      createUser({ name: "Ann" }), createUser({ name: "Ben" }), createUser({ name: "Cy" }),
    ]);
    for (const m of [shared, blockedByA, blockerOfA, blockedByB]) {
      await connect(a, m);
      await connect(b, m);
    }
    // Block rows written directly so the connections survive (as a row that outlived its block would).
    await db.block.createMany({
      data: [
        { blockerId: a.id, blockedId: blockedByA.id },
        { blockerId: blockerOfA.id, blockedId: a.id },
        { blockerId: blockedByB.id, blockedId: b.id },
      ],
    });
    const r = await mutualConnections(a.id, b.id);
    expect(r.count).toBe(1);
    expect(r.users.map((u) => u.id)).toEqual([shared.id]);
    const profile = await getPublicProfile(viewerOf(a), b.username);
    expect(profile && !profile.restricted && profile.mutual.users.map((u) => u.id)).toEqual([shared.id]);
  });

  it("leaves members blocked either way out of \"People you may know\"", async () => {
    const me = await createUser();
    const friend = await createUser();
    const [blockedByMe, blockerOfMe, stranger] = await Promise.all([createUser(), createUser(), createUser()]);
    await connect(me, friend);
    // Each candidate is a friend of a friend, so each would be suggested through a mutual connection.
    for (const c of [blockedByMe, blockerOfMe, stranger]) await connect(friend, c);
    expect((await suggestPeople(me.id, 10)).map((s) => s.user.id).sort()).toEqual([blockedByMe.id, blockerOfMe.id, stranger.id].sort());

    await blockUser(me, blockedByMe.id);
    await blockUser(blockerOfMe, me.id);
    const suggested = await suggestPeople(me.id, 10);
    expect(suggested.map((s) => s.user.id)).toEqual([stranger.id]);
    expect(suggested[0]?.reason).toBe("1 mutual connection");
    // And the other way round: the blocked members are not offered me either.
    for (const other of [blockedByMe, blockerOfMe]) {
      expect((await suggestPeople(other.id, 10)).some((s) => s.user.id === me.id)).toBe(false);
    }
  });

  it("enforces the owner's network visibility in the service", async () => {
    const owner = await createUser();
    const connected = await createUser();
    const stranger = await createUser();
    await connect(owner, connected);
    const asViewer = (id: string | null) => (id ? { id } : null);
    const lists = (viewerId: string | null) =>
      Promise.all([
        listConnections(asViewer(viewerId), owner.id),
        listFollowers(asViewer(viewerId), owner.id),
        listFollowing(asViewer(viewerId), owner.id),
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
    // Mention and follower notifications are background jobs.
    expect(await db.notification.count({ where: { userId: ana.id, type: "MENTION" } })).toBe(0);
    await drainJobs();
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
    expect(thread[0]?.replies).toHaveLength(2);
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

  it("writes notifications in each recipient's saved language (I18N-02)", async () => {
    const owner = await createUser({ name: "Olga Dona" });
    const lia = await createUser({ name: "Lia Língua" });
    const ben = await createUser({ name: "Ben English" });
    await db.user.update({ where: { id: lia.id }, data: { locale: "pt-BR" } });
    const p = await createProject(owner, { name: "Orbit", slug: "orbit-i18n", summary: "Satellite data made simple", category: "RESEARCH", stage: "MVP", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
    await follow(lia, { projectId: p.id });
    await follow(ben, { projectId: p.id });
    const mine = await createPost(lia, post("Primeira publicação"));
    await toggleLike(ben, mine.id);
    await addComment(ben, { postId: mine.id, body: "Nice one" });
    await createPost(owner, post(`Shipped! @${lia.username} @${ben.username}`, { actingAs: `project:${p.id}` }));
    await drainJobs();
    const texts = async (userId: string) => (await db.notification.findMany({ where: { userId }, orderBy: { createdAt: "asc" }, select: { type: true, text: true } })).map((n) => `${n.type}: ${n.text}`);
    expect(await texts(lia.id)).toEqual(expect.arrayContaining([
      "POST_LIKE: Ben English curtiu sua publicação.",
      "POST_COMMENT: Ben English comentou: “Nice one”",
      `MENTION: Olga Dona mencionou você: “Shipped! @${lia.username} @${ben.username}”`,
      "ENTITY_UPDATE: Orbit publicou uma novidade.",
    ]));
    expect(await texts(ben.id)).toEqual(expect.arrayContaining([`MENTION: Olga Dona mentioned you: “Shipped! @${lia.username} @${ben.username}”`, "ENTITY_UPDATE: Orbit posted an update."]));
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
    expect(feed.items[0]?.post.id).toBe(fp.id);
    expect(said(feed.items[0]?.reason)).toBe("From your network");
    expect(feedReasonText(feed.items[0]?.reason, feedPtBR)).toBe("Da sua rede");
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
    expect(said(oppPost.reason)).toMatch(/^Matches your skills: (React|TypeScript), (React|TypeScript)$/);
    expect(order.indexOf(skillPost.id)).toBeLessThan(order.indexOf(friendPost.id));
    expect(order.indexOf(friendPost.id)).toBeLessThan(order.indexOf(interestPost.id));
    expect(said(feed.items.find((i) => i.post.id === interestPost.id)!.reason)).toBe("Related to your interests: Education");
    expect(feedReasonText(feed.items.find((i) => i.post.id === interestPost.id)!.reason, feedPtBR)).toBe("Ligado aos seus interesses: Education");
    expect(order.at(-1)).toBe(unrelated.id);
  });

  it("keeps older network and profile matches in For you on a busy site, and pages without repeats", async () => {
    const me = await createUser();
    const friend = await createUser();
    const stranger = await createUser();
    await setSkills(me, ["React"]);
    await sendConnectionRequest(me, friend.id);
    await respondToConnectionRequest(friend, me.id, true);

    const daysAgo = (n: number) => new Date(Date.now() - n * 86400 * 1000);
    const matching = await createPost(stranger, post("Hooks patterns I keep reusing #react"));
    const fromFriend = await createPost(friend, post("Shipped the beta last week"));
    const opp = await createOpportunity(stranger, {
      owner: "user", position: "frontend-developer", title: "React developer for a community map",
      description: "Help us build the map interface in React. Remote and flexible.",
      category: "ENGINEERING", collaborationType: "VOLUNTEER", workMode: "REMOTE", compensationType: "NONE",
      skills: ["React"], topics: [], publish: true,
    });
    await db.post.updateMany({ where: { id: { in: [matching.id, fromFriend.id] } }, data: { createdAt: daysAgo(4) } });
    await db.post.updateMany({ where: { opportunityId: opp.id }, data: { createdAt: daysAgo(6) } });
    await db.opportunity.update({ where: { id: opp.id }, data: { publishedAt: daysAgo(6) } });
    // A busy site: far more new unrelated posts than any site-wide pool holds.
    await db.post.createMany({ data: Array.from({ length: 450 }, (_, i) => ({ authorId: stranger.id, body: `Unrelated post ${i}` })) });

    const seen: string[] = [];
    let feed = await getFeed(viewerOf(me));
    const later = await createPost(stranger, post("Posted while I was reading #react"));
    for (;;) {
      seen.push(...feed.items.map((i) => i.post.id));
      if (!feed.nextCursor) break;
      feed = await getFeed(viewerOf(me), { cursor: feed.nextCursor });
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain(matching.id);
    expect(seen).toContain(fromFriend.id);
    const oppPost = await db.post.findFirstOrThrow({ where: { opportunityId: opp.id }, select: { id: true } });
    expect(seen).toContain(oppPost.id);
    // Later pages keep the first page's ranking: a post made in between waits for the next visit.
    expect(seen).not.toContain(later.id);
    expect((await getFeed(viewerOf(me))).items.map((i) => i.post.id)).toContain(later.id);
  });

  it("starts For you from the first page when the cursor is junk or out of range", async () => {
    const me = await createUser();
    const other = await createUser();
    await createPost(other, post("Hello hive"));
    const first = (await getFeed(viewerOf(me))).items.map((i) => i.post.id);
    expect(first).toHaveLength(1);
    const cursor = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    for (const bad of [
      "not-a-cursor!!",
      cursor({ at: 1 }),
      cursor([-1e300, 1, 0, "x"]),
      cursor([Date.now() - 30 * 86400 * 1000, 1, 0, "x"]),
      cursor([Date.now() + 86400 * 1000, 1, 0, "x"]),
      cursor([Date.now(), 1, 0, "x".repeat(200)]),
    ]) {
      const feed = await getFeed(viewerOf(me), { cursor: bad });
      expect(feed.items.map((i) => i.post.id)).toEqual(first);
    }
  });

  // A small network is read per source and a large one by walking the newest posts; both must agree.
  for (const [shape, perSourceMax] of [["per source", FEED_CONFIG.networkPerSourceMax], ["walk", 0]] as const) {
    it(`pages Latest by cursor through the network, newest first, without repeats or gaps (${shape})`, async () => {
      const config = FEED_CONFIG as { networkPerSourceMax: number };
      const saved = config.networkPerSourceMax;
      config.networkPerSourceMax = perSourceMax;
      try {
        const me = await createUser();
        const friend = await createUser();
        const followed = await createUser();
        const stranger = await createUser();
        const blocker = await createUser();
        const blockedByMe = await createUser();
        await sendConnectionRequest(me, friend.id);
        await respondToConnectionRequest(friend, me.id, true);
        await follow(me, { userId: followed.id });
        const proj = await createProject(stranger, { name: "Relay", slug: `relay-${shape.replace(" ", "-")}`, summary: "A project the viewer follows", category: "WEB", stage: "IDEA", visibility: "PUBLIC", isOpenSource: false, acceptsBeginners: false, tech: [], topics: [] });
        const org = await createOrganization(stranger, { name: "Relay Org", slug: `relay-org-${shape.replace(" ", "-")}`, type: "COMPANY", tags: [] });
        await follow(me, { projectId: proj.id });
        await follow(me, { organizationId: org.id });
        await blockUser(blocker, me.id);
        await blockUser(me, blockedByMe.id);

        const at = Date.now() - 3600_000;
        const tie = new Date(at); // 22 posts share this instant, so the id orders them across the page boundary
        await db.post.createMany({
          data: [
            ...Array.from({ length: 25 }, (_, i) => ({ authorId: friend.id, body: `friend ${i}`, createdAt: i < 20 ? tie : new Date(at - i * 1000) })),
            ...Array.from({ length: 5 }, (_, i) => ({ authorId: followed.id, body: `followed ${i}`, createdAt: new Date(at - i * 1500) })),
            ...Array.from({ length: 3 }, (_, i) => ({ authorId: stranger.id, projectId: proj.id, body: `project ${i}`, createdAt: new Date(at - i * 700) })),
            ...Array.from({ length: 3 }, (_, i) => ({ authorId: stranger.id, organizationId: org.id, body: `org ${i}`, createdAt: new Date(at - i * 900) })),
            { authorId: me.id, body: "mine", createdAt: new Date(at - 60_000) },
            // Not shown: outside the network, blocked either way, removed.
            { authorId: stranger.id, body: "stranger", createdAt: tie },
            { authorId: blocker.id, projectId: proj.id, body: "blocker", createdAt: tie },
            { authorId: blockedByMe.id, organizationId: org.id, body: "blocked", createdAt: tie },
            { authorId: friend.id, body: "removed", createdAt: tie, status: "REMOVED" },
          ],
        });
        const expected = (
          await db.post.findMany({
            where: { body: { notIn: ["stranger", "blocker", "blocked", "removed"] } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true },
          })
        ).map((p) => p.id);
        expect(expected).toHaveLength(37);

        const seen: string[] = [];
        let feed = await getFeed(viewerOf(me), { mode: "latest" });
        const later = await createPost(friend, post("Posted while I was reading"));
        for (;;) {
          seen.push(...feed.items.map((i) => i.post.id));
          if (!feed.nextCursor) break;
          expect(feed.hasMore).toBe(true);
          feed = await getFeed(viewerOf(me), { mode: "latest", cursor: feed.nextCursor });
        }
        // Later pages continue after the last post shown, so a new post neither shifts nor repeats them.
        expect(seen).toEqual(expected);
        expect(seen).not.toContain(later.id);
        expect((await getFeed(viewerOf(me), { mode: "latest" })).items[0]?.post.id).toBe(later.id);
      } finally {
        config.networkPerSourceMax = saved;
      }
    });
  }

  it("stops the large-network walk at FEED_CONFIG.networkScanDays before the top of the page", async () => {
    const config = FEED_CONFIG as { networkPerSourceMax: number };
    const saved = config.networkPerSourceMax;
    config.networkPerSourceMax = 0;
    try {
      const me = await createUser();
      const friend = await createUser();
      await sendConnectionRequest(me, friend.id);
      await respondToConnectionRequest(friend, me.id, true);
      const recent = await createPost(friend, post("Recent"));
      const old = await createPost(friend, post("Long ago"));
      await db.post.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - (FEED_CONFIG.networkScanDays + 5) * 86400 * 1000) } });
      expect((await getFeed(viewerOf(me), { mode: "latest" })).items.map((i) => i.post.id)).toEqual([recent.id]);
      config.networkPerSourceMax = saved; // read per source, the whole history is reachable
      expect((await getFeed(viewerOf(me), { mode: "latest" })).items.map((i) => i.post.id)).toEqual([recent.id, old.id]);
    } finally {
      config.networkPerSourceMax = saved;
    }
  });

  it("starts Latest from the first page when the cursor is junk or out of range", async () => {
    const me = await createUser();
    const friend = await createUser();
    await sendConnectionRequest(me, friend.id);
    await respondToConnectionRequest(friend, me.id, true);
    await db.post.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ authorId: friend.id, body: `friend ${i}`, createdAt: new Date(Date.now() - i * 1000) })) });
    const first = (await getFeed(viewerOf(me), { mode: "latest" })).items.map((i) => i.post.id);
    expect(first).toHaveLength(15);
    const cursor = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const forYouCursor = (await getFeed(viewerOf(me))).nextCursor;
    for (const bad of [
      "not-a-cursor!!",
      "x".repeat(300),
      forYouCursor!,
      cursor({ createdAt: 1, id: "x" }),
      cursor([Date.now()]),
      cursor([1.5, "x"]),
      cursor([-1, "x"]),
      cursor([1e300, "x"]),
      cursor([Date.now() + 2 * 86400 * 1000, "x"]),
      cursor(["1", "x"]),
      cursor([Date.now(), ""]),
      cursor([Date.now(), 42]),
      cursor([Date.now(), "x".repeat(65)]),
    ]) {
      const feed = await getFeed(viewerOf(me), { mode: "latest", cursor: bad });
      expect(feed.items.map((i) => i.post.id)).toEqual(first);
    }
  });

  it("serves Latest and For you to a viewer with more connections than Postgres allows bind parameters", async () => {
    const me = await createUser();
    const friendA = await createUser();
    const friendB = await createUser();
    const stranger = await createUser();
    const n = 66_000;
    await db.$executeRaw`
      INSERT INTO "User" (id, email, username, "updatedAt")
      SELECT 'syn' || g, 'syn' || g || '@example.test', 'syn' || g, now() FROM generate_series(1, ${n}::int) g`;
    await db.$executeRaw`
      INSERT INTO "Connection" ("userAId", "userBId", "requesterId", status) -- userAId < userBId: cuids start with "c"
      SELECT ${me.id}::text, 'syn' || g, ${me.id}::text, 'ACCEPTED' FROM generate_series(1, ${n}::int) g`;
    for (const friend of [friendA, friendB]) {
      await sendConnectionRequest(me, friend.id);
      await respondToConnectionRequest(friend, me.id, true);
    }
    const a = await createPost(friendA, post("From the first friend"));
    const b = await createPost(friendB, post("From the second friend"));
    const s = await createPost(stranger, post("From a stranger"));

    const latest = await getFeed(viewerOf(me), { mode: "latest" });
    expect(latest.items.map((i) => i.post.id)).toEqual([b.id, a.id]);
    const forYou = await getFeed(viewerOf(me));
    expect(forYou.items.slice(0, 2).map((i) => said(i.reason))).toEqual(["From your network", "From your network"]);
    expect(forYou.items.at(-1)!.post.id).toBe(s.id);
  });

  it("moderation removes reported content from public access", async () => {
    const author = await createUser();
    const reporter = await createUser();
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const p = await createPost(author, post("spammy spam"));
    const r = await fileReport(reporter, { targetType: "POST", targetId: p.id, reason: "SPAM" });
    await expect(fileReport(reporter, { targetType: "POST", targetId: p.id, reason: "SPAM" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(resolveReport(reporter, r.id, "remove_content")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await resolveReport(mod, r.id, "remove_content", "spam");
    expect(await getPost(viewerOf(reporter), p.id)).toBeNull();
    expect(await db.auditLog.count({ where: { action: "moderation.remove_content" } })).toBe(1);
  });

  it("loads the moderation queue previews with one query per target type", async () => {
    const author = await createUser({ name: "Ada Author", username: "ada" });
    const mod = withRecentTwoFactor(await createUser({ role: "MODERATOR" }));
    const posts = await Promise.all(["one", "two", "three"].map((b) => createPost(author, post(`post ${b}`))));
    const [p0, p1] = [required(posts[0], "first post"), required(posts[1], "second post")];
    const comment = await addComment(author, { postId: p0.id, body: "a comment" });
    const report = (targetType: "USER" | "POST" | "COMMENT" | "MESSAGE", targetId: string) =>
      db.report.create({ data: { targetType, targetId, reason: "SPAM" } });
    // Several reports per type, including two on the same post and one on a message that no longer exists.
    for (const p of posts) await report("POST", p.id);
    await report("POST", p0.id);
    await report("COMMENT", comment.id);
    await report("USER", author.id);
    await report("MESSAGE", "gone");

    const calls = {
      postFindMany: vi.spyOn(db.post, "findMany"), commentFindMany: vi.spyOn(db.comment, "findMany"),
      userFindMany: vi.spyOn(db.user, "findMany"), messageFindMany: vi.spyOn(db.message, "findMany"),
      postFindUnique: vi.spyOn(db.post, "findUnique"), commentFindUnique: vi.spyOn(db.comment, "findUnique"),
      userFindUnique: vi.spyOn(db.user, "findUnique"), messageFindUnique: vi.spyOn(db.message, "findUnique"),
    };
    let reports;
    try {
      reports = await listReports(mod);
      expect(calls.postFindMany).toHaveBeenCalledTimes(1);
      expect(calls.commentFindMany).toHaveBeenCalledTimes(1);
      expect(calls.userFindMany).toHaveBeenCalledTimes(1);
      expect(calls.messageFindMany).toHaveBeenCalledTimes(1);
      for (const k of ["postFindUnique", "commentFindUnique", "userFindUnique", "messageFindUnique"] as const) expect(calls[k]).not.toHaveBeenCalled();
      // Duplicate targets are loaded once.
      expect(calls.postFindMany.mock.calls[0]?.[0]?.where?.id).toEqual({ in: posts.map((p) => p.id) });
    } finally {
      vi.restoreAllMocks();
    }

    expect(reports).toHaveLength(7);
    const target = (type: string, id: string) => required(reports.find((r) => r.targetType === type && r.targetId === id), `${type} ${id} report`).target;
    expect(target("POST", p1.id)).toEqual({ title: "Post by @ada", body: "post two", href: `/posts/${p1.id}`, status: "PUBLISHED", fromEvidence: false });
    expect(reports.filter((r) => r.targetId === p0.id).map((r) => r.target.body)).toEqual(["post one", "post one"]);
    expect(target("COMMENT", comment.id)).toEqual({ title: "Comment by @ada", body: "a comment", href: `/posts/${p0.id}#c-${comment.id}`, status: "PUBLISHED", fromEvidence: false });
    expect(target("USER", author.id)).toEqual({ title: "Ada Author", body: null, href: "/u/ada", status: "ACTIVE", fromEvidence: false });
    expect(target("MESSAGE", "gone")).toEqual({ title: "Deleted message", body: null, href: null, status: "DELETED", fromEvidence: false });
  });
});
