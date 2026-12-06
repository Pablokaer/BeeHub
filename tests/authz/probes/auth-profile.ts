/** §1 Account, sessions and GDPR (AUTH) and §2 User / Profile (PROF). */
import { expect } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { required } from "@/lib/invariant";
import {
  authenticate, changeEmail, changePassword, createSession, deactivateAccount, listSessions, requestAccountDeletion, requestPasswordReset,
  resendVerification, resetPassword, revokeOtherSessions, revokeSession, signup, verifyEmail, viewerFromSessionToken,
} from "@/server/auth/service";
import { exportAccountData } from "@/server/account-export";
import { randomToken, sha256 } from "@/server/security/crypto";
import { queueNotificationDigests } from "@/server/notification-email";
import { updateNotificationPreferences } from "@/server/notifications";
import { deleteExperience, getPublicProfile, updateProfile, upsertExperience } from "@/server/profiles";
import { searchPeople } from "@/server/search";
import { suggestCandidatesFor, suggestPeople } from "@/server/matching";
import { getPost } from "@/server/posts";
import { getProjectPage } from "@/server/projects";
import { setOpportunityTags, setUserTags, TagUsageChanges } from "@/server/tags";
import { resendVerificationAction, verifyEmailAction } from "@/app/actions/auth";
import { setLocaleAction } from "@/app/actions/locale";
import { LOCALE_COOKIE } from "@/lib/i18n/locales";
import {
  changeEmailAction, changePasswordAction, deactivateAccountAction, deleteAccountAction, revokeOtherSessionsAction, revokeSessionAction,
  updateNotificationPrefsAction, updateProfileAction,
} from "@/app/actions/settings";
import SettingsPage from "@/app/(app)/settings/page";
import ProfileConnectionsPage from "@/app/(app)/u/[username]/connections/page";
import { GET as exportRoute } from "@/app/api/me/export/route";
import { GET as mentionsRoute } from "@/app/api/mentions/route";
import { act, pageOutcome, pageProps, signIn, view, type Outcome } from "../harness";
import { jar } from "../session-jar";
import { block, connect, mkOpportunity, mkPost, mkUser, uniq, who, type U } from "../world";
import { createUser, deleteAccountNow, drainJobs } from "../../helpers";
import { same, type ProbeTable } from "./types";
import type { UserStatus } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";

const PASSWORD = "correct horse battery";

/** A user with sign-in credentials (created through signup), in the given status. */
async function credentialUser(status: UserStatus = "ACTIVE") {
  const u = await createUser({ username: uniq("pw") });
  if (status !== "ACTIVE") await db.user.update({ where: { id: u.id }, data: { status } });
  return u;
}

/** Issue a single-use auth link token of each kind. The raw value is a random 32-byte token (as in production),
 *  not a password, so storing its SHA-256 is right: a high-entropy token needs no slow hash. */
async function resetToken(userId: string) {
  const raw = randomToken(32);
  await db.authToken.create({ data: { userId, type: "PASSWORD_RESET", tokenHash: sha256(raw), expiresAt: inOneHour() } });
  return raw;
}

async function verifyToken(userId: string) {
  const raw = randomToken(32);
  await db.authToken.create({ data: { userId, type: "EMAIL_VERIFY", tokenHash: sha256(raw), expiresAt: inOneHour() } });
  return raw;
}

const inOneHour = () => new Date(Date.now() + 3600_000);

// ───────────── §1 AUTH ─────────────

const SELF = "MBR (on self)";
const OTHER = "Other user's resource";

const auth: ProbeTable = {
  "AUTH-01": {
    run: async (status) => {
      const u = await credentialUser(status as UserStatus);
      return act(() => authenticate(u.email, PASSWORD, { ip: uniq("ip") }));
    },
  },
  "AUTH-02": {
    run: async (status) => {
      const u = await mkUser({ status: status as UserStatus });
      const { token: t } = await createSession(u.id);
      return view(() => viewerFromSessionToken(t));
    },
  },
  "AUTH-03": {
    run: async (status) => {
      const u = await mkUser({ status: status as UserStatus });
      await requestPasswordReset(u.email, { ip: uniq("ip") });
      // The reset email is queued; its token is issued when the send-email job runs.
      await drainJobs();
      return (await db.authToken.count({ where: { userId: u.id, type: "PASSWORD_RESET" } })) ? "A" : "N";
    },
  },
  "AUTH-04": {
    run: async (status) => {
      const u = await mkUser({ status: status as UserStatus });
      const t = await resetToken(u.id);
      return act(() => resetPassword(t, "a brand new password"));
    },
  },
  "AUTH-05": {
    run: async (status) => {
      const u = await mkUser({ status: status as UserStatus });
      await db.notification.create({ data: { userId: u.id, type: "CONNECTION_REQUEST", href: "/network/requests", text: "Digest me", emailStatus: "QUEUED" } });
      await queueNotificationDigests();
      return (await db.emailOutbox.count({ where: { to: u.email, kind: "notification-digest" } })) ? "A" : "N";
    },
    custom: {
      ACTIVE: async () => {
        // "A (if verified)": an unverified active account gets no digest.
        const verified = await mkUser();
        const unverified = await mkUser({ verified: false });
        for (const u of [verified, unverified]) {
          await db.notification.create({ data: { userId: u.id, type: "CONNECTION_REQUEST", href: "/network/requests", text: "Digest me", emailStatus: "QUEUED" } });
        }
        await queueNotificationDigests();
        expect(await db.emailOutbox.count({ where: { to: verified.email, kind: "notification-digest" } })).toBe(1);
        expect(await db.emailOutbox.count({ where: { to: unverified.email, kind: "notification-digest" } })).toBe(0);
      },
    },
  },
  "AUTH-10": {
    gate: { action: changePasswordAction },
    run: async () => {
      const u = await credentialUser();
      return act(() => changePassword(u, PASSWORD, "another long password", null));
    },
  },
  "AUTH-11": {
    gate: { action: changeEmailAction },
    run: async () => {
      const u = await credentialUser();
      return act(() => changeEmail(u, `${uniq("new")}@authz.test`, PASSWORD));
    },
  },
  "AUTH-12": {
    gate: { page: () => SettingsPage() },
    run: async (key) => {
      const [me, other] = await Promise.all([mkUser(), mkUser()]);
      const [mine, theirs] = await Promise.all([createSession(me.id), createSession(other.id)]);
      const sessions = await listSessions(me);
      const target = key === OTHER ? theirs : mine;
      return sessions.some((s) => s.tokenHash === sha256(target.token)) ? "A" : "N";
    },
  },
  "AUTH-13": {
    gate: { action: revokeSessionAction },
    run: async (key) => {
      const [me, other] = await Promise.all([mkUser(), mkUser()]);
      await createSession(me.id);
      await createSession(other.id);
      const target = await db.session.findFirstOrThrow({ where: { userId: key === OTHER ? other.id : me.id } });
      await revokeSession(me, target.id);
      // The cell is about the effect: a session that survives was not revoked.
      return (await db.session.count({ where: { id: target.id } })) ? "N" : "A";
    },
  },
  "AUTH-14": {
    gate: { action: revokeOtherSessionsAction },
    run: async () => {
      const u = await mkUser();
      const keep = await createSession(u.id);
      await createSession(u.id);
      return act(() => revokeOtherSessions(u.id, keep.id));
    },
  },
  "AUTH-15": { gate: { action: deactivateAccountAction }, run: async () => { const u = await credentialUser(); return act(() => deactivateAccount(u, PASSWORD)); } },
  "AUTH-16": { gate: { action: deleteAccountAction }, run: async () => { const u = await credentialUser(); return act(() => requestAccountDeletion(u, PASSWORD)); } },
  "AUTH-17": { gate: { route: () => exportRoute() }, run: async () => { const u = await mkUser(); return view(() => exportAccountData(u)); } },
  "AUTH-18": { gate: { action: resendVerificationAction }, run: async () => { const u = await mkUser(); return act(() => resendVerification(u)); } },
  "AUTH-19": {
    gate: { action: verifyEmailAction },
    // The link works without a session: every column verifies a token it holds.
    run: async () => {
      const u = await mkUser({ verified: false });
      const t = await verifyToken(u.id);
      return act(() => verifyEmail(t));
    },
  },
  "AUTH-20": {
    gate: { action: updateProfileAction },
    run: async (key) => {
      const me = await mkUser();
      if (key !== OTHER) {
        return act(() => updateProfile(me, { displayName: "New name", languages: [], links: [], availability: [], preferredWorkModes: [], preferredCollabs: [], skills: [], interests: [] }));
      }
      const other = await mkUser();
      const exp = await db.experience.create({ data: { userId: other.id, title: "Engineer", company: "Acme", startDate: new Date("2020-01-01") } });
      const edit = await act(() => upsertExperience(me, { id: exp.id, title: "Hijacked", company: "Evil", startDate: new Date("2020-01-01") } as never));
      await deleteExperience(me, exp.id);
      const untouched = (await db.experience.findUnique({ where: { id: exp.id } }))?.title === "Engineer";
      return same([edit, untouched ? "N" : "A"]);
    },
  },
  "AUTH-21": {
    gate: { action: updateNotificationPrefsAction },
    run: async () => { const u = await mkUser(); return act(() => updateNotificationPreferences(u, [{ type: "POST_LIKE", inApp: false, email: false }])); },
  },
  "AUTH-23": {
    // The gate saves the choice on the shared unverified account, whose later gate checks read English
    // error text: keep it English (#232 translates action errors into the member's saved language).
    gate: { action: setLocaleAction, fields: { locale: "en" } },
    // Signed out, the choice lands in the cookie only; signed in, also on the member's own row.
    run: async (key) => {
      const me = key === "ANON" ? null : await mkUser();
      await signIn(me);
      const fd = new FormData();
      fd.set("locale", "pt-BR");
      const r = await setLocaleAction(null, fd);
      const cookie = jar.get(LOCALE_COOKIE);
      jar.clear();
      if (!r?.ok) return "D";
      const saved = me ? (await db.user.findUnique({ where: { id: me.id }, select: { locale: true } }))?.locale : "pt-BR";
      return cookie === "pt-BR" && saved === "pt-BR" ? "A" : `unexpected(cookie=${cookie}, saved=${saved})`;
    },
    subjects: { [SELF]: ["SELF"] },
  },
  "AUTH-22": {
    run: async () => {
      const old = await credentialUser();
      await deleteAccountNow(old, PASSWORD);
      return act(() => signup({ ageConfirmed: true, displayName: "Newcomer", username: old.username, email: `${uniq("n")}@authz.test`, password: PASSWORD }, { ip: uniq("ip") }));
    },
  },
};
for (const id of ["AUTH-10", "AUTH-11", "AUTH-14", "AUTH-15", "AUTH-16", "AUTH-17", "AUTH-18", "AUTH-19", "AUTH-21"]) required(auth[id], id).subjects = { [SELF]: ["SELF"] };

// ───────────── §2 PROF ─────────────

type ProfileOpts = { status?: UserStatus; profile?: Partial<Prisma.ProfileCreateWithoutUserInput> };

/**
 * Viewer for a profile subject: ANON (null), MBR, SELF (the target), BLK_BY (target blocked
 * the viewer), BLK_OF (viewer blocked the target), MOD/ADMIN.
 */
async function profileViewer(key: string, target: U): Promise<U | null> {
  if (key === "ANON") return null;
  if (key === "SELF") return target;
  if (key === "BLK_BY" || key === "BLK_OF") {
    const v = await mkUser();
    await (key === "BLK_BY" ? block(target.id, v.id) : block(v.id, target.id));
    return v;
  }
  return who({}, key);
}

async function asProfile(key: string, o: ProfileOpts, fn: (target: U, viewer: U | null) => Promise<Outcome>) {
  const target = await mkUser({ profile: o.profile });
  const viewer = await profileViewer(key, target);
  if (o.status) await db.user.update({ where: { id: target.id }, data: { status: o.status } });
  return fn(target, viewer);
}

const PROFILE_SUBJECTS = { MBR: ["MBR"], SELF: ["SELF"], "BLK (T↔viewer)": ["BLK_BY", "BLK_OF"], STAFF: ["MOD", "ADMIN"] };

const profileOutcome = async (viewer: U | null, username: string): Promise<Outcome> => {
  const p = await getPublicProfile(viewer as never, username);
  return !p ? "N" : p.restricted ? "R" : "A";
};

async function memberOfProjects(userId: string) {
  const mk = (data: Partial<Prisma.ProjectUncheckedCreateInput>) =>
    db.project.create({ data: { slug: uniq("pp"), name: "Profile project", summary: "On a profile", ...data, members: { create: { userId, role: "MEMBER" } } } });
  return { pub: await mk({}), priv: await mk({ visibility: "PRIVATE" }), archived: await mk({ status: "ARCHIVED" }) };
}

async function profileProjects(viewerKey: string) {
  const target = await mkUser();
  const viewer = await profileViewer(viewerKey, target);
  const { pub, priv, archived } = await memberOfProjects(target.id);
  const p = await getPublicProfile(viewer as never, target.username);
  if (!p || p.restricted) return null;
  const ids = new Set([...p.projectsCreated, ...p.projectsParticipating].map((m) => m.project.id));
  return { pub: ids.has(pub.id), priv: ids.has(priv.id), archived: ids.has(archived.id) };
}

async function inPeopleSearch(viewerKey: string, profile: Partial<Prisma.ProfileCreateWithoutUserInput>) {
  const target = await mkUser({ profile });
  const viewer = await profileViewer(viewerKey, target);
  const r = await searchPeople(viewer as never, { q: target.username });
  return r.items.some((u) => u.id === target.id);
}

async function mentionResults(viewer: U, q: string) {
  await signIn(viewer);
  const res = await mentionsRoute(new NextRequest(`http://localhost/api/mentions?q=${q}`));
  const body = (await res.json()) as { results: { handle: string }[] };
  return body.results.map((r) => r.handle);
}

/** Runs a tag write outside a transaction and applies its usage deltas, as the services do. */
async function withTagUsage(write: (u: TagUsageChanges) => Promise<void>) {
  const u = new TagUsageChanges();
  await write(u);
  await u.apply();
}

/** A manager's opportunity and a candidate whose skills match it (PROF-12). */
async function suggestedOnOpportunity(profile: Partial<Prisma.ProfileCreateWithoutUserInput>, blockedWithManager = false) {
  const [manager, candidate] = await Promise.all([mkUser(), mkUser({ profile: { availability: ["OPEN_TO_VOLUNTEER"], preferredCollabs: ["VOLUNTEER"], ...profile } })]);
  const skills = [uniq("Skill"), uniq("Skill"), uniq("Skill")];
  await withTagUsage((u) => setUserTags(candidate.id, "SKILL", skills, db, u));
  const o = await mkOpportunity({ createdById: manager.id });
  await withTagUsage((u) => setOpportunityTags(o.id, "SKILL", skills, db, u));
  if (blockedWithManager) await block(candidate.id, manager.id);
  // What the opportunity page shows the manager (it excludes users blocked either way with them).
  return (await suggestCandidatesFor(manager.id, o.id, 6)).some((r) => r.user.id === candidate.id);
}

/** "People you may know": the viewer shares skills with a target. */
async function inPeopleYouMayKnow(profile: Partial<Prisma.ProfileCreateWithoutUserInput>, blocked = false) {
  const [viewer, target] = await Promise.all([mkUser(), mkUser({ profile })]);
  const tag = uniq("Interest");
  await withTagUsage((u) => setUserTags(viewer.id, "INTEREST", [tag], db, u));
  await withTagUsage((u) => setUserTags(target.id, "INTEREST", [tag], db, u));
  if (blocked) await block(target.id, viewer.id);
  return (await suggestPeople(viewer.id, 40)).some((s) => s.user.id === target.id);
}

const profile: ProbeTable = {
  "PROF-01": { subjects: PROFILE_SUBJECTS, run: (k) => asProfile(k, {}, (t, v) => profileOutcome(v, t.username)) },
  "PROF-02": { subjects: PROFILE_SUBJECTS, run: (k) => asProfile(k, { profile: { visibility: "MEMBERS" } }, (t, v) => profileOutcome(v, t.username)) },
  "PROF-03": {
    subjects: PROFILE_SUBJECTS,
    run: async (k) => same(await Promise.all((["DEACTIVATED", "SUSPENDED", "DELETED"] as const).map((status) => asProfile(k, { status }, (t, v) => profileOutcome(v, t.username))))),
  },
  "PROF-04": {
    subjects: PROFILE_SUBJECTS,
    run: (k) => asProfile(k, { profile: { location: "Lisbon", showLocation: false } }, async (t, v) => {
      const p = await getPublicProfile(v as never, t.username);
      return p && !p.restricted && p.location ? "A" : "N";
    }),
  },
  ...Object.fromEntries((["EVERYONE", "CONNECTIONS", "ONLY_ME"] as const).map((setting, i) => [`PROF-0${5 + i}`, {
    subjects: PROFILE_SUBJECTS,
    run: (k: string) => asProfile(k, { profile: { connectionsVisible: setting } }, async (t, v) => {
      const p = await getPublicProfile(v as never, t.username);
      return p && !p.restricted && p.connectionCount !== null ? "A" : "N";
    }),
  }])),
  "PROF-06": {
    subjects: PROFILE_SUBJECTS,
    run: (k) => asProfile(k, { profile: { connectionsVisible: "CONNECTIONS" } }, async (t, v) => {
      const p = await getPublicProfile(v as never, t.username);
      return p && !p.restricted && p.connectionCount !== null ? "A" : "N";
    }),
    custom: {
      MBR: async () => {
        const t = await mkUser({ profile: { connectionsVisible: "CONNECTIONS" } });
        const [stranger, friend] = await Promise.all([mkUser(), mkUser()]);
        await connect(friend.id, t.id);
        expect((await getPublicProfile(stranger, t.username))?.connectionCount ?? null).toBeNull();
        expect((await getPublicProfile(friend, t.username))?.connectionCount ?? null).not.toBeNull();
      },
    },
  },
  "PROF-08": {
    subjects: PROFILE_SUBJECTS,
    // The followers/following tabs list people only for the `connectionsVisible` audience (F-11, #53);
    // otherwise the page renders the "Network is private" state.
    run: (k) => asProfile(k, { profile: { connectionsVisible: "ONLY_ME" } }, async (t, v) => {
      const page = same([
        await pageOutcome(v, () => ProfileConnectionsPage(pageProps({ username: t.username }, { tab: "followers" }))),
        await pageOutcome(v, () => ProfileConnectionsPage(pageProps({ username: t.username }, { tab: "following" }))),
      ]);
      if (page !== "A") return page;
      return (await getPublicProfile(v as never, t.username))?.networkVisible ? "A" : "N";
    }),
  },
  "PROF-09": {
    subjects: PROFILE_SUBJECTS,
    run: (k) => profileProjects(k).then((r) => (r ? "A" : "N")),
    custom: {
      ANON: async () => expect(await profileProjects("ANON")).toEqual({ pub: true, priv: false, archived: false }),
      MBR: async () => expect(await profileProjects("MBR")).toEqual({ pub: true, priv: false, archived: false }),
      SELF: async () => expect(await profileProjects("SELF")).toEqual({ pub: true, priv: true, archived: false }),
      STAFF: async () => {
        for (const k of ["MOD", "ADMIN"]) expect(await profileProjects(k), k).toEqual({ pub: true, priv: false, archived: false });
      },
    },
  },
  "PROF-10": {
    subjects: PROFILE_SUBJECTS,
    run: (k) => inPeopleSearch(k, {}).then((r) => (r ? "A" : "N")),
    custom: {
      ANON: async () => {
        expect(await inPeopleSearch("ANON", {})).toBe(true);
        expect(await inPeopleSearch("ANON", { searchable: false })).toBe(false);
        expect(await inPeopleSearch("ANON", { visibility: "MEMBERS" })).toBe(false);
      },
      ...Object.fromEntries(([["MBR", ["MBR"]], ["SELF", ["SELF"]], ["STAFF", ["MOD", "ADMIN"]]] as [string, string[]][]).map(([col, keys]) => [col, async () => {
        for (const k of keys) {
          expect(await inPeopleSearch(k, { visibility: "MEMBERS" }), k).toBe(true);
          expect(await inPeopleSearch(k, { searchable: false }), k).toBe(false);
        }
      }])),
    },
  },
  "PROF-11": {
    subjects: PROFILE_SUBJECTS,
    gate: { route: () => mentionsRoute(new NextRequest("http://localhost/api/mentions?q=a")) },
    run: (k) => asProfile(k, {}, async (t, v) => ((await mentionResults(v!, t.username)).includes(t.username.toLowerCase()) ? "A" : "N")),
  },
  "PROF-12": {
    custom: {
      MBR: async () => {
        expect(await suggestedOnOpportunity({})).toBe(true);
        expect(await suggestedOnOpportunity({ searchable: false })).toBe(false);
        expect(await suggestedOnOpportunity({ visibility: "MEMBERS" })).toBe(false);
        expect(await suggestedOnOpportunity({ availability: ["UNAVAILABLE"] })).toBe(false);
      },
      // A candidate blocked with the manager is not suggested (F-09, #53).
      "BLK (T↔viewer)": async () => expect(await suggestedOnOpportunity({}, true)).toBe(false),
    },
  },
  "PROF-13": {
    subjects: { "BLK (T↔viewer)": ["BLK"] },
    run: async () => ((await inPeopleYouMayKnow({}, true)) ? "A" : "N"),
    custom: {
      MBR: async () => {
        expect(await inPeopleYouMayKnow({})).toBe(true);
        expect(await inPeopleYouMayKnow({ searchable: false })).toBe(false);
      },
    },
  },
  "PROF-14": {
    subjects: { ...PROFILE_SUBJECTS, "BLK (T↔viewer)": [] },
    // A members-only author's card on a public post: the full card, or the "BeeHub member"
    // placeholder (no username, no headline) a signed-out visitor gets (GH-20).
    run: (k) => asProfile(k, { profile: { visibility: "MEMBERS" } }, async (t, v) => {
      const post = await mkPost({ authorId: t.id });
      const p = await getPost(v as never, post.id);
      if (!p) return "N";
      if (p.author.profile?.headline) return "A";
      return p.author.username === "" ? "R" : "N";
    }),
    custom: {
      // Blocked either way: hidden from team member lists (SEC-08, #53) and their posts are hidden.
      "BLK (T↔viewer)": async () => {
        for (const k of ["BLK_BY", "BLK_OF"]) {
          const t = await mkUser({ profile: { visibility: "MEMBERS" } });
          const v = await profileViewer(k, t);
          const project = await db.project.create({ data: { slug: uniq("team"), name: "Team", summary: "Team list", members: { create: { userId: t.id, role: "MEMBER" } } } });
          const page = await getProjectPage(v as never, project.slug);
          expect(page?.project.members.some((m) => m.user.id === t.id), k).toBe(false);
          const post = await mkPost({ authorId: t.id });
          expect(await getPost(v as never, post.id), k).toBeNull();
        }
      },
    },
  },
};

export const authProfileProbes: ProbeTable = { ...auth, ...profile };
