import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { AVATAR_ART } from "@/lib/art-catalog";
import { HIDDEN_PERSON_NAME } from "@/lib/people";
import { redactPeople } from "@/server/person-visibility";
import { createProject, getProjectPage } from "@/server/projects";
import { createOrganization, getOrganizationPage } from "@/server/organizations";
import { createOpportunity, getOpportunity, latestOpportunities } from "@/server/opportunities";
import { addComment, createPost, getPost, listComments, listLikers, listPostsFor, toggleLike } from "@/server/posts";
import { quickSearch, searchOpportunities, searchPeople, searchPosts } from "@/server/search";
import { follow, listConnections, listFollowers, listFollowing, respondToConnectionRequest, sendConnectionRequest } from "@/server/social/graph";
import { getPublicProfile } from "@/server/profiles";
import { canReadMedia } from "@/server/media-access";
import { createUser, resetDb, viewerOf, type TestUser } from "../helpers";

/**
 * SEC-04: a MEMBERS-only profile must be a neutral placeholder for signed-out visitors on
 * every surface that shows people. Each surface is checked by serializing what the service
 * returns: the member's name, username and avatar must not appear anywhere in it.
 */

const SECRET_NAME = "Sabine Secretbee";
const SECRET_USERNAME = "sabinesecret";
const SECRET_ART = AVATAR_ART[3]!.id;
const SECRET_AVATAR_KEY = "2026/sec04-hidden-avatar.px.webp";
const SECRET_HEADLINE = "Hidden headline of a private member";

const project = (slug: string) => ({
  name: `Project ${slug}`,
  slug,
  summary: "A project with a members-only teammate.",
  category: "AI_ML" as const,
  stage: "PROTOTYPE" as const,
  visibility: "PUBLIC" as const,
  isOpenSource: true,
  acceptsBeginners: true,
  tech: ["Python"],
  topics: ["Education"],
});

const opportunity = (owner: string, title: string) => ({
  owner,
  position: "frontend-developer",
  title,
  description: "Help us build the web interface in React and TypeScript.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: [],
  publish: true,
});

const post = (body: string, extra: Record<string, unknown> = {}) => ({ actingAs: "user", type: "TEXT" as const, body, imageKeys: [], ...extra });

/** Fails with the leaked value when the payload identifies the hidden member. */
function expectNoLeak(payload: unknown) {
  const json = JSON.stringify(payload);
  for (const secret of [SECRET_NAME, SECRET_USERNAME, SECRET_ART, SECRET_AVATAR_KEY, SECRET_HEADLINE]) expect(json).not.toContain(secret);
}

function expectLeak(payload: unknown) {
  const json = JSON.stringify(payload);
  expect(json).toContain(SECRET_NAME);
  expect(json).toContain(SECRET_USERNAME);
}

async function makeHidden(): Promise<TestUser> {
  const u = await createUser({ name: SECRET_NAME, username: SECRET_USERNAME });
  await db.mediaAsset.create({ data: { key: SECRET_AVATAR_KEY, ownerId: u.id, mimeType: "image/webp", sizeBytes: 1 } });
  await db.profile.update({ where: { userId: u.id }, data: { visibility: "MEMBERS", avatarKey: SECRET_AVATAR_KEY, headline: SECRET_HEADLINE } });
  return u;
}

describe("SEC-04: members-only people on cards and lists", () => {
  beforeEach(resetDb);

  it("hides members-only people from signed-out visitors on every surface", async () => {
    const hidden = await makeHidden();
    const pub = await createUser({ name: "Paula Public", username: "paulapublic" });
    const member = viewerOf(pub);

    // Team, org membership, opportunities (personal and project), posts, comments, likes.
    const proj = await createProject(hidden, project("hive-lab"));
    await db.projectMember.create({ data: { projectId: proj.id, userId: pub.id, role: "MEMBER" } });
    await createOrganization(hidden, { name: "Hive Org", slug: "hive-org", type: "STARTUP", tags: [] });
    const personalOpp = await createOpportunity(hidden, opportunity("user", "Personal gig from a private member"));
    const projectOpp = await createOpportunity(hidden, opportunity(`project:${proj.id}`, "Project role posted by a private member"));
    const hiddenPost = await createPost(hidden, post("Notes from the hive #pollen"));
    await addComment(hidden, { postId: hiddenPost.id, body: "Adding a thought" });
    await toggleLike(hidden, hiddenPost.id);
    const share = await createPost(pub, post("Worth a read", { repostOfId: hiddenPost.id }));
    const publicPost = await createPost(pub, post("Public update #pollen"));
    await addComment(hidden, { postId: publicPost.id, body: "Reply from the hidden member" });
    await toggleLike(hidden, publicPost.id);

    // Network of the public member.
    await sendConnectionRequest(hidden, pub.id);
    await respondToConnectionRequest(pub, hidden.id, true);
    await follow(hidden, { userId: pub.id });
    await follow(pub, { userId: hidden.id });

    const surfaces: Record<string, (viewer: typeof member | null) => Promise<unknown>> = {
      "people search": (v) => searchPeople(v, { q: "Sabine" }),
      "quick search": (v) => quickSearch(v, "Sabine"),
      "opportunity search": (v) => searchOpportunities(v, {}),
      "latest opportunities": (v) => latestOpportunities(v),
      "personal opportunity": (v) => getOpportunity(v, personalOpp.id),
      "project opportunity": (v) => getOpportunity(v, projectOpp.id),
      "project page": (v) => getProjectPage(v, "hive-lab"),
      "organization page": (v) => getOrganizationPage(v, "hive-org"),
      "post page": (v) => getPost(v, hiddenPost.id),
      "shared post": (v) => getPost(v, share.id),
      "post search": (v) => searchPosts(v, { q: "pollen" }),
      "tag posts": (v) => listPostsFor(v, { tagSlug: "pollen" }),
      "profile posts (shares)": (v) => listPostsFor(v, { authorId: pub.id, asSelfOnly: true }),
      comments: (v) => listComments(v, publicPost.id),
      "comments on own post": (v) => listComments(v, hiddenPost.id),
      likers: (v) => listLikers(v, publicPost.id),
      connections: (v) => listConnections(v, pub.id),
      followers: (v) => listFollowers(v, pub.id),
      following: (v) => listFollowing(v, pub.id),
    };

    for (const [name, load] of Object.entries(surfaces)) {
      const signedOut = await load(null);
      expect(signedOut, name).toBeTruthy();
      try {
        expectNoLeak(signedOut);
      } catch (e) {
        throw new Error(`${name} leaks the members-only profile to a signed-out visitor: ${(e as Error).message}`);
      }
    }

    // Signed-in members still see the real person everywhere.
    for (const [name, load] of Object.entries(surfaces)) {
      try {
        expectLeak(await load(member));
      } catch (e) {
        throw new Error(`${name} should show the member to a signed-in viewer: ${(e as Error).message}`);
      }
    }
  });

  it("renders the placeholder with the same shape and keeps public people intact", async () => {
    const hidden = await makeHidden();
    const pub = await createUser({ name: "Paula Public", username: "paulapublic" });
    const proj = await createProject(hidden, project("hive-lab"));
    await db.projectMember.create({ data: { projectId: proj.id, userId: pub.id, role: "MEMBER" } });

    const page = await getProjectPage(null, "hive-lab");
    const members = page!.project.members;
    const placeholder = members.find((m) => m.user.id === hidden.id)!.user;
    expect(placeholder.username).toBe("");
    expect(placeholder.profile).toMatchObject({ displayName: HIDDEN_PERSON_NAME, headline: null, avatarKey: null, avatarArt: null, visibility: "MEMBERS" });
    expect(page!.project.createdBy?.username).toBe("");
    const visible = members.find((m) => m.user.id === pub.id)!.user;
    expect(visible.username).toBe("paulapublic");
    expect(visible.profile?.displayName).toBe("Paula Public");
  });

  it("keeps the members-only profile page and its portrait from signed-out visitors", async () => {
    const hidden = await makeHidden();
    const p = await getPublicProfile(null, SECRET_USERNAME);
    expect(p).toEqual({ restricted: true, username: SECRET_USERNAME });
    expect(await canReadMedia(null, SECRET_AVATAR_KEY)).toBe(false);
    const visitor = await createUser();
    expect(await canReadMedia(visitor, SECRET_AVATAR_KEY)).toBe(true);
    const full = await getPublicProfile(viewerOf(visitor), SECRET_USERNAME);
    expect(full && !full.restricted && full.displayName).toBe(SECRET_NAME);
    // Public again: the portrait is public again.
    await db.profile.update({ where: { userId: hidden.id }, data: { visibility: "PUBLIC" } });
    expect(await canReadMedia(null, SECRET_AVATAR_KEY)).toBe(true);
  });
});

describe("redactPeople", () => {
  const person = (visibility?: string) => ({
    id: "u1",
    username: "someone",
    status: "ACTIVE",
    skills: [{ tag: { slug: "react", name: "React" } }],
    profile: { displayName: "Some One", headline: "Hi", avatarKey: "k", avatarArt: "a", showLocation: true, availability: ["OPEN_TO_WORK"], ...(visibility ? { visibility } : {}) },
  });

  it("passes everything through for signed-in viewers", () => {
    const data = { items: [person("MEMBERS")] };
    expect(redactPeople({ id: "viewer" }, data)).toBe(data);
  });

  it("redacts nested members-only people, keeps public ones and fails closed without visibility", () => {
    const at = new Date();
    const out = redactPeople(null, { at, list: [{ author: person("MEMBERS") }, { author: person("PUBLIC") }, { author: person() }] });
    expect(out.at).toBe(at);
    expect(out.list[0]?.author).toEqual({
      id: "u1",
      username: "",
      status: "ACTIVE",
      skills: [],
      profile: { displayName: HIDDEN_PERSON_NAME, headline: null, avatarKey: null, avatarArt: null, showLocation: false, availability: [], visibility: "MEMBERS" },
    });
    expect(out.list[1]?.author).toEqual(person("PUBLIC"));
    expect(out.list[2]?.author.username).toBe("");
  });
});
