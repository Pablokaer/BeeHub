/** §7 Post (POST), §8 Comment (CMT), §9 Follow (FOL), §10 Connection (CON), §11 Block (BLK), §12 Message (MSG), §13 Notification (NTF). */
import { expect } from "vitest";
import { db } from "@/server/db";
import { required } from "@/lib/invariant";
import { addComment, createPost, deleteComment, deletePost, getPost, listComments, listLikers, listPostsFor, toggleLike, toggleSave } from "@/server/posts";
import { getFeed } from "@/server/feed";
import { searchPosts } from "@/server/search";
import {
  blockUser, cancelConnectionRequest, follow, listBlocked, listConnections, listFollowers, listFollowing, mutualConnections, removeConnection, respondToConnectionRequest,
  respondToFollowRequest, sendConnectionRequest, unblockUser, unfollow,
} from "@/server/social/graph";
import { getPublicProfile, updatePrivacy } from "@/server/profiles";
import { suggestPeople } from "@/server/matching";
import { blockConversationMember, getConversation, sendMessage, startConversation } from "@/server/messaging";
import { listNotifications, markAllNotificationsRead, markNotificationRead, notify } from "@/server/notifications";
import { fileReport } from "@/server/moderation";
import { applyToOpportunity } from "@/server/applications";
import {
  blockAction, blockInConversationAction, cancelConnectionAction, commentAction, connectAction, createPostAction, deleteCommentAction, deletePostAction, followAction,
  markAllNotificationsReadAction, markNotificationReadAction, removeConnectionAction, reportAction, respondConnectionAction, respondFollowAction,
  sendMessageAction, startConversationAction, toggleLikeAction, toggleSaveAction, unfollowAction,
} from "@/app/actions/social";
import { unblockAction } from "@/app/actions/settings";
import FeedPage from "@/app/(app)/feed/page";
import BlockedPage from "@/app/(app)/settings/blocked/page";
import NotificationsPage from "@/app/(app)/notifications/page";
import { GET as pollMessages } from "@/app/api/messages/[id]/route";
import { NextRequest } from "next/server";
import { act, classifyError, gateOutcome, pageProps, signIn, view, type Outcome } from "../harness";
import { block, connect, mkOpportunity, mkOrg, mkPost, mkProject, mkUser, uniq, who, type ProjectLadder, type U } from "../world";
import { createUser, deleteAccountNow } from "../../helpers";
import { same, withSubjects, type ProbeTable } from "./types";
import type { Prisma } from "@/generated/prisma/client";

const text = (body = "Matrix post") => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [] as string[] });

// ───────────── §7 Post ─────────────

type PostSetup = { project?: Parameters<typeof mkProject>[0]; post?: Partial<Prisma.PostUncheckedCreateInput>; asOrg?: boolean };

/**
 * A post published as a public project by its EDITOR (the AUTHOR). Keys: ANON, MBR, AUTHOR,
 * BLK (blocked with the author), ADM/OD_ADM/OD_OWN (ENT-ADM: direct and delegated), MOD/ADMIN.
 */
async function asPost(key: string, s: PostSetup, fn: (post: { id: string; authorId: string }, a: U | null, L: ProjectLadder) => Promise<Outcome>) {
  const L = await mkProject(s.project);
  const post = await mkPost({ authorId: L.EDT.id, ...(s.asOrg ? { organizationId: L.org!.id } : { projectId: L.project.id }), body: uniq("matrixpost "), ...s.post });
  let a: U | null = null;
  if (key === "AUTHOR") a = L.EDT;
  else if (key === "BLK") await block(L.EDT.id, (a = await mkUser()).id);
  else if (key !== "ANON") a = await who(L, key);
  return fn(post, a, L);
}

const POST_SUBJECTS = { AUTHOR: ["AUTHOR"], "BLK (author)": ["BLK"], "ENT-ADM": ["ADM", "OD_ADM", "OD_OWN"], STAFF: ["MOD", "ADMIN"] };
const viewPost = (s: PostSetup) => (k: string) => asPost(k, s, (p, a) => view(() => getPost(a as never, p.id)));

async function ownedKey(ownerId: string) {
  const key = `2026/${uniq("postimage")}bbbbbbbbbbbbbbbbbbbb.webp`;
  await db.mediaAsset.create({ data: { key, ownerId, mimeType: "image/webp", sizeBytes: 1 } });
  return key;
}

/** A share of `original` by a third party; returns whether `viewer` sees the original as unavailable. */
async function repostUnavailable(viewerKey: string, hide: "removed" | "blocked") {
  const [author, sharer] = await Promise.all([mkUser(), mkUser()]);
  const original = await mkPost({ authorId: author.id });
  const share = await mkPost({ authorId: sharer.id, repostOfId: original.id, body: "" });
  let viewer: U | null = null;
  if (viewerKey === "AUTHOR") viewer = author;
  else if (viewerKey !== "ANON") viewer = await who({}, viewerKey === "ENT" ? "MBR" : viewerKey);
  if (hide === "removed") await db.post.update({ where: { id: original.id }, data: { status: "REMOVED" } });
  else await block(author.id, viewer!.id);
  const p = await getPost(viewer as never, share.id);
  return p?.repostUnavailable;
}

const post: ProbeTable = withSubjects(POST_SUBJECTS, {
  "POST-01": { run: viewPost({}) },
  "POST-02": {
    run: async (k) => same([
      await viewPost({ project: { visibility: "PRIVATE" } })(k),
      await viewPost({ project: { status: "ARCHIVED" } })(k),
      await asPost(k, { asOrg: true }, async (p, a, L) => {
        await db.organization.update({ where: { id: L.org!.id }, data: { status: "ARCHIVED" } });
        return view(() => getPost(a as never, p.id));
      }),
    ]),
  },
  "POST-03": { run: viewPost({ post: { status: "REMOVED" } }) },
  "POST-04": { run: viewPost({ post: { status: "DELETED" } }) },
  "POST-05": {
    // A personal post: posts made as an org or project keep a DELETED author (PRIV-02, tests/integration/account-erasure.test.ts).
    run: async (k) => same(await Promise.all((["SUSPENDED", "DEACTIVATED", "DELETED"] as const).map((status) => asPost(k, {}, async (_p, a, L) => {
      const p = await mkPost({ authorId: L.EDT.id, body: uniq("matrixpost ") });
      await db.user.update({ where: { id: L.EDT.id }, data: { status } });
      return view(() => getPost(a as never, p.id));
    })))),
  },
  "POST-06": { gate: { action: createPostAction }, run: async (k) => act(async () => createPost(await who({}, k), text())) },
  "POST-07": {
    gate: { action: createPostAction },
    run: (k) => asPost(k, {}, async (_p, a, L) => same([
      await act(() => createPost(a!, { ...text(), actingAs: `project:${L.project.id}` })),
      ...(k.startsWith("OD_") || k === "MBR" || k === "MOD" || k === "ADMIN" ? [await act(() => createPost(a!, { ...text(), actingAs: `org:${L.org!.id}` }))] : []),
    ])),
  },
  "POST-08": {
    gate: { action: createPostAction },
    custom: Object.fromEntries(([["MBR", ["MBR"]], ["STAFF", ["MOD", "ADMIN"]]] as [string, string[]][]).map(([col, keys]) => [col, async () => {
      for (const k of keys) {
        const a = await who({}, k);
        const other = await mkUser();
        expect(await act(async () => createPost(a, { ...text(), imageKeys: [await ownedKey(a.id)] })), `${k} own upload`).toBe("A");
        expect(await act(async () => createPost(a, { ...text(), imageKeys: [await ownedKey(other.id)] })), `${k} someone else's upload`).toBe("D");
      }
    }])),
  },
  "POST-09": {
    gate: { action: createPostAction },
    run: async (k) => {
      const a = await who({}, k);
      const stranger = await mkUser();
      const o = await mkOpportunity({ createdById: stranger.id });
      return act(() => createPost(a, { ...text(), type: "OPPORTUNITY", opportunityId: o.id }));
    },
  },
  "POST-10": { gate: { action: createPostAction }, run: (k) => asPost(k, {}, (p, a) => act(() => createPost(a!, { ...text(""), repostOfId: p.id }))) },
  "POST-11": {
    gate: { action: createPostAction },
    run: (k) => asPost(k, {}, async (p, a) => {
      const sharer = await mkUser();
      const share = await mkPost({ authorId: sharer.id, repostOfId: p.id, body: "" });
      return act(() => createPost(a!, { ...text("Sharing a share"), repostOfId: share.id }));
    }),
  },
  "POST-12": { gate: { action: deletePostAction }, run: (k) => asPost(k, {}, (p, a) => act(() => deletePost(a!, p.id))) },
  "POST-13": { gate: { action: toggleLikeAction }, run: (k) => asPost(k, {}, (p, a) => act(() => toggleLike(a!, p.id))) },
  "POST-14": { gate: { action: toggleSaveAction }, run: (k) => asPost(k, {}, (p, a) => act(() => toggleSave(a!, p.id))) },
  "POST-15": {
    // A liker the viewer is blocked with (for BLK), otherwise an unrelated liker.
    run: (k) => asPost(k === "BLK" ? "MBR" : k, {}, async (p, a) => {
      const liker = await mkUser();
      await toggleLike(liker, p.id);
      if (k === "BLK") await block(liker.id, a!.id);
      if (!(await getPost(a as never, p.id))) return "N";
      return (await listLikers(a as never, p.id)).some((l) => l.user.username === liker.username) ? "A" : "N";
    }),
  },
  "POST-16": {
    gate: { page: () => FeedPage(pageProps()) },
    subjects: { "BLK (author)": ["BLK"] },
    run: async () => {
      const [viewer, author] = await Promise.all([mkUser(), mkUser()]);
      await db.follow.create({ data: { followerId: viewer.id, userId: author.id } });
      const p = await mkPost({ authorId: author.id });
      await block(author.id, viewer.id);
      return (await getFeed(viewer, { mode: "latest" })).items.some((i) => i.post.id === p.id) ? "A" : "N";
    },
    custom: {
      MBR: async () => {
        const [viewer, author, hidden] = await Promise.all([mkUser(), mkUser(), mkUser()]);
        await db.follow.createMany({ data: [{ followerId: viewer.id, userId: author.id }, { followerId: viewer.id, userId: hidden.id }] });
        const [visible, removed, blockedPost] = await Promise.all([mkPost({ authorId: author.id }), mkPost({ authorId: author.id, status: "REMOVED" }), mkPost({ authorId: hidden.id })]);
        await block(viewer.id, hidden.id);
        for (const mode of ["latest", "for-you"] as const) {
          const ids = (await getFeed(viewer, { mode })).items.map((i) => i.post.id);
          // "For you" ranks a global candidate pool, so only "latest" is guaranteed to show this post.
          if (mode === "latest") expect(ids, mode).toContain(visible.id);
          expect(ids, mode).not.toContain(removed.id);
          expect(ids, mode).not.toContain(blockedPost.id);
        }
      },
    },
  },
  "POST-17": {
    run: (k) => asPost(k, { asOrg: false }, async (p, a, L) => same([
      (await listPostsFor(a as never, { authorId: L.EDT.id })).items.some((i) => i.id === p.id) ? "A" : "N",
      (await listPostsFor(a as never, { projectId: L.project.id })).items.some((i) => i.id === p.id) ? "A" : "N",
      (await searchPosts(a as never, { q: (await db.post.findUniqueOrThrow({ where: { id: p.id } })).body })).items.some((i) => i.id === p.id) ? "A" : "N",
    ])),
  },
  "POST-18": {
    custom: {
      ANON: async () => expect(await repostUnavailable("ANON", "removed")).toBe(true),
      MBR: async () => expect(await repostUnavailable("MBR", "removed")).toBe(true),
      AUTHOR: async () => expect(await repostUnavailable("AUTHOR", "removed")).toBe(true),
      "BLK (author)": async () => expect(await repostUnavailable("MBR", "blocked")).toBe(true),
      "ENT-ADM": async () => expect(await repostUnavailable("ENT", "removed")).toBe(true),
      // Staff read the share itself; the removed original is still rendered as unavailable.
      STAFF: async () => {
        for (const k of ["MOD", "ADMIN"]) expect(await repostUnavailable(k, "removed"), k).toBe(true);
      },
    },
  },
});

// ───────────── §8 Comment ─────────────

/**
 * A public project post by its EDITOR with a top-level comment by a third member. Keys add
 * CAUTHOR (comment author), PAUTHOR (post author), BLK_POST, BLK_PARENT.
 */
async function asComment(key: string, s: PostSetup, fn: (ctx: { post: { id: string }; comment: { id: string } }, a: U | null) => Promise<Outcome>) {
  const postKey = key === "PAUTHOR" ? "AUTHOR" : key === "BLK_POST" ? "BLK" : key === "CAUTHOR" || key === "BLK_PARENT" ? "ANON" : key;
  return asPost(postKey, s, async (p, a) => {
    const commenter = await mkUser();
    const comment = await db.comment.create({ data: { postId: p.id, authorId: commenter.id, body: "Top-level comment" } });
    if (key === "CAUTHOR") a = commenter;
    if (key === "BLK_PARENT") await block(commenter.id, (a = await mkUser()).id);
    return fn({ post: p, comment }, a);
  });
}

const CMT_SUBJECTS = {
  "COMMENT AUTHOR": ["CAUTHOR"], "POST AUTHOR": ["PAUTHOR"], "ENT-ADM": ["ADM", "OD_ADM", "OD_OWN"],
  "BLK with post author": ["BLK_POST"], "BLK with parent-comment author": ["BLK_PARENT"], STAFF: ["MOD", "ADMIN"],
};

const comment: ProbeTable = withSubjects(CMT_SUBJECTS, {
  "CMT-01": { gate: { action: commentAction }, run: (k) => asComment(k, {}, ({ post: p }, a) => act(() => addComment(a!, { postId: p.id, body: "Nice post" }))) },
  "CMT-02": {
    gate: { action: commentAction },
    run: (k) => asComment(k, {}, ({ post: p, comment: c }, a) => act(() => addComment(a!, { postId: p.id, parentId: c.id, body: "A reply" }))),
  },
  "CMT-03": {
    run: async (k) => same(await Promise.all(([{ project: { visibility: "PRIVATE" } }, { post: { status: "REMOVED" } }] as PostSetup[]).map((s) =>
      asComment(k, s, ({ post: p }, a) => (a ? act(() => addComment(a, { postId: p.id, body: "Hello?" })) : view(() => getPost(null, p.id))))))),
  },
  "CMT-04": {
    run: (k) => asComment(k, {}, async ({ post: p, comment: c }, a) => {
      const rows = await listComments(a as never, p.id);
      return rows.some((r) => r.id === c.id) ? "A" : "N";
    }),
    custom: {
      "BLK with post author": async () => {
        // The viewer is blocked with the author of a comment: that comment is hidden.
        const [author, viewer] = await Promise.all([mkUser(), mkUser()]);
        const p = await mkPost({ authorId: (await mkUser()).id });
        const c = await db.comment.create({ data: { postId: p.id, authorId: author.id, body: "Hidden" } });
        await block(author.id, viewer.id);
        expect((await listComments(viewer, p.id)).some((r) => r.id === c.id)).toBe(false);
      },
      "BLK with parent-comment author": async () => {
        const [author, viewer, replier] = await Promise.all([mkUser(), mkUser(), mkUser()]);
        const p = await mkPost({ authorId: (await mkUser()).id });
        const c = await db.comment.create({ data: { postId: p.id, authorId: author.id, body: "Parent" } });
        const r = await db.comment.create({ data: { postId: p.id, authorId: replier.id, parentId: c.id, body: "Reply" } });
        await block(author.id, viewer.id);
        const ids = (await listComments(viewer, p.id)).flatMap((x) => [x.id, ...x.replies.map((y) => y.id)]);
        expect(ids).not.toContain(c.id);
        expect(ids).not.toContain(r.id);
      },
    },
  },
  "CMT-05": { gate: { action: deleteCommentAction }, run: (k) => asComment(k, {}, ({ comment: c }, a) => act(() => deleteComment(a!, c.id))) },
});

// ───────────── §9 Follow, §10 Connection, §11 Block ─────────────

const follows: ProbeTable = {
  "FOL-01": {
    gate: { action: followAction },
    run: async (k) => {
      const [a, t] = await Promise.all([mkUser(), mkUser()]);
      if (k === "BLK") await block(t.id, a.id);
      return act(() => follow(a, { userId: t.id }));
    },
    custom: {
      MBR: async () => {
        const [a, open, approval, friendWithApproval] = await Promise.all([mkUser(), mkUser(), mkUser({ profile: { followApproval: true } }), mkUser({ profile: { followApproval: true } })]);
        await connect(a.id, friendWithApproval.id);
        expect(await follow(a, { userId: open.id })).toBe("ACTIVE");
        expect(await follow(a, { userId: approval.id })).toBe("PENDING");
        expect(await follow(a, { userId: friendWithApproval.id })).toBe("ACTIVE");
        const unverified = await mkUser({ verified: false });
        expect(await gateOutcome({ action: followAction }, unverified), "UNV").toBe("A");
      },
    },
  },
  "FOL-02": {
    gate: { action: followAction },
    run: async () => {
      const [a, L] = await Promise.all([mkUser(), mkProject()]);
      return same([await act(() => follow(a, { organizationId: L.org!.id })), await act(() => follow(a, { projectId: L.project.id }))]);
    },
  },
  "FOL-03": {
    gate: { action: unfollowAction },
    run: async () => {
      const [a, other, t] = await Promise.all([mkUser(), mkUser(), mkUser()]);
      await db.follow.createMany({ data: [{ followerId: a.id, userId: t.id }, { followerId: other.id, userId: t.id }] });
      await unfollow(a, { userId: t.id });
      const [mine, theirs] = await Promise.all([db.follow.count({ where: { followerId: a.id, userId: t.id } }), db.follow.count({ where: { followerId: other.id, userId: t.id } })]);
      return mine === 0 && theirs === 1 ? "A" : `mine=${mine} theirs=${theirs}`;
    },
  },
  "FOL-04": {
    gate: { action: respondFollowAction },
    run: async (k) => {
      const [follower, target, stranger] = await Promise.all([mkUser(), mkUser({ profile: { followApproval: true } }), mkUser()]);
      await follow(follower, { userId: target.id });
      return act(() => respondToFollowRequest(k === "target T" ? target : stranger, follower.id, true));
    },
  },
  "FOL-05": {
    run: async () => {
      const [follower, target] = await Promise.all([mkUser(), mkUser({ profile: { followApproval: true } })]);
      await follow(follower, { userId: target.id });
      await updatePrivacy(target, { visibility: "PUBLIC", showLocation: true, connectionsVisible: "EVERYONE", messagePermission: "EVERYONE", followApproval: false, searchable: true });
      return (await db.follow.findFirst({ where: { followerId: follower.id, userId: target.id } }))?.status === "ACTIVE" ? "A" : "N";
    },
  },
};

/** Two users with a connection row; `k` picks who acts. */
async function asConnection(k: string, status: "PENDING" | "ACCEPTED" | null, fn: (a: U, other: U) => Promise<Outcome>) {
  const [requester, recipient, stranger] = await Promise.all([mkUser(), mkUser(), mkUser()]);
  if (status) {
    const [userAId, userBId] = requester.id < recipient.id ? [requester.id, recipient.id] : [recipient.id, requester.id];
    await db.connection.create({ data: { userAId, userBId, requesterId: requester.id, status } });
  }
  if (k === "Requester") return fn(requester, recipient);
  if (k === "Recipient") return fn(recipient, requester);
  if (k === "BLK") {
    await block(recipient.id, stranger.id);
    return fn(stranger, recipient);
  }
  return fn(stranger, recipient);
}

const connections: ProbeTable = {
  "CON-01": { gate: { action: connectAction }, run: (k) => asConnection(k, null, (a, o) => act(() => sendConnectionRequest(a, o.id))) },
  "CON-02": {
    gate: { action: connectAction },
    run: async () => {
      const [a, b] = await Promise.all([mkUser(), mkUser()]);
      await sendConnectionRequest(a, b.id);
      await respondToConnectionRequest(b, a.id, false);
      return act(() => sendConnectionRequest(a, b.id));
    },
  },
  "CON-03": {
    gate: { action: respondConnectionAction },
    // The non-member tries to answer the pending request addressed to the recipient.
    run: (k) => asConnection(k, "PENDING", async (a, o) => {
      if (k === "MBR") {
        const [requester] = await db.connection.findMany({ where: { OR: [{ userAId: o.id }, { userBId: o.id }] } }).then((r) => r.map((x) => x.requesterId));
        return act(() => respondToConnectionRequest(a, required(requester, "pending request"), true));
      }
      return act(() => respondToConnectionRequest(a, o.id, true));
    }),
  },
  "CON-04": {
    gate: { action: cancelConnectionAction },
    run: (k) => asConnection(k, "PENDING", async (a, o) => {
      if (k === "MBR") {
        const row = await db.connection.findFirstOrThrow({ where: { OR: [{ userAId: o.id }, { userBId: o.id }] } });
        return act(() => cancelConnectionRequest(a, row.requesterId === o.id ? o.id : row.requesterId));
      }
      return act(() => cancelConnectionRequest(a, o.id));
    }),
  },
  "CON-05": { gate: { action: removeConnectionAction }, run: (k) => asConnection(k, "ACCEPTED", (a, o) => act(() => removeConnection(a, o.id))) },
};

/**
 * A third party (owner) whose network holds the viewer V, a control member C and a member X
 * blocked with V (`dir`: V blocked X, or X blocked V). X and C are connected to the owner and
 * follow it both ways; M is a mutual connection of V and the owner, also blocked with V. The block
 * rows are inserted directly, so the connections and follows survive and only the read filters
 * can hide them.
 */
async function blockedNetwork(dir: "V_BLOCKED_X" | "X_BLOCKED_V") {
  const [owner, v, c, x, m] = await Promise.all([mkUser(), mkUser(), mkUser(), mkUser(), mkUser()]);
  await Promise.all([connect(owner.id, v.id), connect(owner.id, c.id), connect(owner.id, x.id), connect(owner.id, m.id), connect(v.id, m.id)]);
  for (const u of [c, x]) {
    await follow(u, { userId: owner.id });
    await follow(owner, { userId: u.id });
  }
  for (const u of [x, m]) await (dir === "V_BLOCKED_X" ? block(v.id, u.id) : block(u.id, v.id));
  return { owner, v, c, x, m };
}

/** BLK-05: X and M hidden from V on every list surface, while the control member C stays. */
async function blockedHiddenFromLists(dir: "V_BLOCKED_X" | "X_BLOCKED_V"): Promise<Outcome> {
  const { owner, v, c, x, m } = await blockedNetwork(dir);
  const conn = (await listConnections(v, owner.id))?.items.map((u) => u.id);
  const followers = (await listFollowers(v, owner.id))?.map((u) => u.id);
  const following = (await listFollowing(v, owner.id))?.flatMap((r) => (r.user ? [r.user.id] : []));
  const mutual = (await mutualConnections(v.id, owner.id)).users.map((u) => u.id);
  const suggested = (await suggestPeople(v.id, 40)).map((s) => s.user.id);
  const lists = [conn, followers, following, suggested];
  if (lists.some((l) => !l?.includes(c.id))) return "N"; // the surfaces work at all
  if (lists.some((l) => l?.includes(x.id) || l?.includes(m.id)) || mutual.includes(m.id)) return "N";
  return "A";
}

/** BLK-06: the profile's counts equal the lengths of the lists V sees. */
async function countsMatchLists(dir: "V_BLOCKED_X" | "X_BLOCKED_V"): Promise<Outcome> {
  const { owner, v } = await blockedNetwork(dir);
  const p = await getPublicProfile(v, owner.username);
  if (!p || p.restricted) return "N";
  const conn = (await listConnections(v, owner.id))?.items.length;
  const followers = (await listFollowers(v, owner.id))?.length;
  const following = (await listFollowing(v, owner.id))?.length;
  const ok = p.connectionCount === conn && p.followerCount === followers && p.followingCount === following && p.mutual.count === p.mutual.users.length;
  return ok ? "A" : "N";
}

const blocks: ProbeTable = {
  "BLK-01": {
    gate: { action: blockAction },
    run: async (k) => {
      const a = await mkUser();
      const t = k === "target is STAFF" ? await mkUser({ role: "MODERATOR" }) : await mkUser();
      return act(() => blockUser(a, t.id));
    },
  },
  "BLK-02": {
    gate: { action: unblockAction },
    run: async () => {
      const [a, t, other] = await Promise.all([mkUser(), mkUser(), mkUser()]);
      await block(a.id, t.id);
      await block(other.id, t.id);
      await unblockUser(a, t.id);
      // Only the actor's own block is lifted.
      return (await db.block.count({ where: { blockedId: t.id } })) === 1 ? "A" : "N";
    },
  },
  "BLK-03": {
    gate: { page: () => BlockedPage() },
    run: async () => {
      const [a, t, other] = await Promise.all([mkUser(), mkUser(), mkUser()]);
      await block(a.id, t.id);
      await block(other.id, a.id);
      const rows = await listBlocked(a);
      return rows.length === 1 && rows[0]?.blocked.id === t.id ? "A" : "N";
    },
  },
  "BLK-04": {
    // Not enforced: a block leaves shared team membership and pending invitations in place.
    run: async () => {
      const L = await mkProject();
      const outsider = await mkUser();
      const inv = await db.invitation.create({ data: { type: "PROJECT_MEMBER", projectId: L.project.id, inviteeId: outsider.id, inviterId: L.OWN.id, expiresAt: new Date(Date.now() + 86_400_000) } });
      await blockUser(L.MEM, L.EDT.id);
      await blockUser(outsider, L.OWN.id);
      const stillTeammates = (await db.projectMember.count({ where: { projectId: L.project.id, userId: { in: [L.MEM.id, L.EDT.id] } } })) === 2;
      const stillPending = (await db.invitation.findUniqueOrThrow({ where: { id: inv.id } })).status === "PENDING";
      return stillTeammates && stillPending ? "A" : "N";
    },
  },
  "BLK-05": { run: async () => same([await blockedHiddenFromLists("V_BLOCKED_X"), await blockedHiddenFromLists("X_BLOCKED_V")]) },
  "BLK-06": { run: async () => same([await countsMatchLists("V_BLOCKED_X"), await countsMatchLists("X_BLOCKED_V")]) },
};

// ───────────── §12 Messages ─────────────

/** A conversation between P1 and P2. Keys: PART (P1), Non-participant, BLK (P1, blocked with P2), MOD/ADMIN. */
async function asConversation(k: string, fn: (a: U, conversationId: string, other: U) => Promise<Outcome>) {
  const [p1, p2] = await Promise.all([mkUser(), mkUser()]);
  const id = await startConversation(p1, p2.id);
  await sendMessage(p2, id, "Hello");
  if (k === "PART") return fn(p1, id, p2);
  if (k === "BLK") {
    await block(p2.id, p1.id);
    return fn(p1, id, p2);
  }
  return fn(await who({}, k === "Non-participant" ? "MBR" : k), id, p2);
}

const MSG_SUBJECTS = { PART: ["PART"], "Non-participant": ["Non-participant"], "BLK (with the other participant)": ["BLK"], STAFF: ["MOD", "ADMIN"] };

async function canStart(a: U, recipient: U) {
  return act(() => startConversation(a, recipient.id));
}

const messages: ProbeTable = withSubjects(MSG_SUBJECTS, {
  "MSG-01": {
    gate: { action: startConversationAction },
    run: async (k) => {
      const recipient = await mkUser();
      const a = k === "BLK" ? await mkUser() : await who({}, k === "Non-participant" ? "MBR" : k);
      if (k === "BLK") await block(recipient.id, a.id);
      return canStart(a, recipient);
    },
  },
  "MSG-02": {
    gate: { action: startConversationAction },
    // BLK: even a connection can't start a conversation once either side blocked.
    run: async () => {
      const recipient = await mkUser({ profile: { messagePermission: "CONNECTIONS" } });
      const a = await mkUser();
      await connect(a.id, recipient.id);
      await block(recipient.id, a.id);
      return canStart(a, recipient);
    },
    custom: Object.fromEntries(["Non-participant", "STAFF"].map((col) => [col, async () => {
      const keys = col === "STAFF" ? ["MOD", "ADMIN"] : ["MBR"];
      for (const key of keys) {
        const fresh = async () => [await who({}, key === "MBR" ? "MBR" : key), await mkUser({ profile: { messagePermission: "CONNECTIONS" } })] as const;
        // Staff accounts are shared: give each check its own recipient.
        let [a, r] = await fresh();
        expect(await canStart(a, r), `${key} stranger`).toBe("D");
        [a, r] = await fresh();
        await connect(a.id, r.id);
        expect(await canStart(a, r), `${key} connected`).toBe("A");
        [a, r] = await fresh();
        const o = await mkOpportunity({ createdById: r.id });
        await applyToOpportunity(a, { opportunityId: o.id, message: "Applying so we can talk." });
        expect(await canStart(a, r), `${key} application relation`).toBe("A");
        [a, r] = await fresh();
        const L = await mkOrg();
        await db.organizationMember.createMany({ data: [{ organizationId: L.org.id, userId: a.id, role: "MEMBER" }, { organizationId: L.org.id, userId: r.id, role: "MEMBER" }] });
        expect(await canStart(a, r), `${key} shared org`).toBe("A");
      }
    }])),
  },
  "MSG-03": {
    gate: { action: startConversationAction },
    run: async (k) => {
      const recipient = await mkUser();
      const a = k === "BLK" ? await mkUser() : await who({}, k === "Non-participant" ? "MBR" : k);
      if (k === "BLK") await block(recipient.id, a.id);
      await db.user.update({ where: { id: recipient.id }, data: { status: "SUSPENDED" } });
      return canStart(a, recipient);
    },
  },
  "MSG-04": {
    gate: { route: () => pollMessages(new NextRequest("http://localhost/api/messages/x"), { params: Promise.resolve({ id: "x" }) } as never) },
    run: (k) => asConversation(k, (a, id) => view(() => getConversation(a, id))),
  },
  "MSG-05": { gate: { action: sendMessageAction }, run: (k) => asConversation(k, (a, id) => act(() => sendMessage(a, id, "Hi again"))) },
  "MSG-06": {
    run: (k) => asConversation(k, async (a, id, other) => {
      await db.profile.update({ where: { userId: other.id }, data: { messagePermission: "CONNECTIONS" } });
      return act(() => sendMessage(a, id, "Still allowed?"));
    }),
  },
  "MSG-07": {
    run: async () => {
      const [p1, p2] = await Promise.all([mkUser(), createUser({ username: uniq("leaver") })]);
      const id = await startConversation(p1, p2.id);
      await sendMessage(p1, id, "Hello");
      await deleteAccountNow(p2, "correct horse battery");
      const outsider = await mkUser();
      return view(() => getConversation(outsider, id));
    },
    custom: {
      // F-13 (#41, resolved): the remaining participant's thread stays readable but closed.
      PART: async () => {
        const [p1, p2] = await Promise.all([mkUser(), createUser({ username: uniq("leaver") })]);
        const id = await startConversation(p1, p2.id);
        await sendMessage(p1, id, "Hello");
        await deleteAccountNow(p2, "correct horse battery");
        expect(await view(() => getConversation(p1, id))).toBe("A");
        const thread = await getConversation(p1, id);
        expect(thread.other).toBeNull();
        expect(thread.canSend).toBe(false);
        expect(thread.messages.map((m) => m.body)).toEqual(["Hello"]);
        await expect(sendMessage(p1, id, "Still there?")).rejects.toMatchObject({ code: "VALIDATION" });
      },
    },
  },
  "MSG-08": {
    gate: { action: reportAction },
    run: (k) => asConversation(k, async (a, id) => {
      const m = await db.message.findFirstOrThrow({ where: { conversationId: id } });
      return act(() => fileReport(a, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM" }));
    }),
  },
  "MSG-09": {
    gate: { action: reportAction },
    run: (k) => asConversation(k, async (a, id, other) => {
      // Participants report a message they wrote themselves; anyone else gets one of the conversation's.
      const participant = k === "PART" || k === "BLK";
      const m = await db.message.create({ data: { conversationId: id, senderId: participant ? a.id : other.id, body: "Mine" } });
      return act(() => fileReport(a, { targetType: "MESSAGE", targetId: m.id, reason: "SPAM" }));
    }),
  },
  "MSG-10": {
    gate: { action: blockInConversationAction },
    run: (k) => asConversation(k, async (a, id, other) => {
      const outcome = await act(() => blockConversationMember(a, id));
      // Allowed means the other participant is now blocked by the actor, and the thread is closed to them.
      if (outcome === "A") {
        expect(await db.block.count({ where: { blockerId: a.id, blockedId: other.id } })).toBe(1);
        expect((await getConversation(a, id)).canSend).toBe(false);
      }
      return outcome;
    }),
  },
});

// ───────────── §13 Notifications ─────────────

async function asNotification(k: string, fn: (a: U, n: { id: string }) => Promise<Outcome>) {
  const [recipient, other] = await Promise.all([mkUser(), mkUser()]);
  const n = await db.notification.create({ data: { userId: recipient.id, type: "CONNECTION_REQUEST", href: "/network/requests", text: "Hello" } });
  return fn(k === "Recipient" ? recipient : other, n);
}

const notifications: ProbeTable = {
  "NTF-01": {
    gate: { page: () => NotificationsPage(pageProps()) },
    run: (k) => asNotification(k, async (a, n) => ((await listNotifications(a)).items.some((i) => i.id === n.id) ? "A" : "N")),
  },
  "NTF-02": {
    gate: { action: markNotificationReadAction },
    run: (k) => asNotification(k, async (a, n) => {
      await markNotificationRead(a, n.id);
      return (await db.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt ? "A" : "N";
    }),
  },
  "NTF-03": {
    gate: { action: markAllNotificationsReadAction as never },
    run: (k) => asNotification(k, async (a, n) => {
      await markAllNotificationsRead(a);
      return (await db.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt ? "A" : "N";
    }),
  },
  "NTF-04": {
    custom: {
      // F-17 (#56, resolved): the form's href is ignored; the stored href is used, and only if same-origin.
      Recipient: async () => {
        const u = await mkUser();
        const redirectFor = async (href: string) => {
          const n = await db.notification.create({ data: { userId: u.id, type: "CONNECTION_REQUEST", href, text: "Hello" } });
          const fd = new FormData();
          fd.set("id", n.id);
          fd.set("href", "/\\evil.example");
          const digest = await markNotificationReadAction(null, fd).then(() => "", (e: { digest?: string }) => e.digest ?? "");
          expect(classifyError({ digest })).toBe("A");
          return digest;
        };
        await signIn(u);
        const good = await redirectFor("/network/requests");
        expect(good).toContain(";/network/requests;");
        expect(good).not.toContain("evil.example");
        const bad = await redirectFor("/\\evil.example");
        expect(bad).toContain(";/notifications;");
        expect(bad).not.toContain("evil.example");
      },
    },
  },
  "NTF-05": {
    run: async () => {
      const [recipient, actor] = await Promise.all([mkUser(), mkUser()]);
      await block(recipient.id, actor.id);
      return view(() => notify({ userId: recipient.id, actorId: actor.id, type: "NEW_FOLLOWER", href: "/", text: "Hi" }));
    },
  },
  "NTF-06": {
    run: async () => same(await Promise.all((["DEACTIVATED", "SUSPENDED", "DELETED"] as const).map(async (status) => {
      const recipient = await mkUser({ status });
      return view(() => notify({ userId: recipient.id, type: "NEW_FOLLOWER", href: "/", text: "Hi" }));
    }))),
  },
};

export const socialProbes: ProbeTable = { ...post, ...comment, ...follows, ...connections, ...blocks, ...messages, ...notifications };
