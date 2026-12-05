/**
 * Fast fixtures for the authorization matrix: users, and organizations/projects with one
 * account per role. Rows that only read share one fixture (`once`); rows that mutate build
 * their own, so every cell starts from the same state.
 */
import { db } from "@/server/db";
import { isStaff, type Viewer } from "@/server/auth/types";
import type { Prisma } from "@/generated/prisma/client";
import type { EntityStatus, ProjectVisibility, SiteRole, UserStatus } from "@/generated/prisma/enums";

export type U = Viewer;

let seq = 0;
export const uniq = (prefix: string) => `${prefix}${++seq}x${Math.random().toString(36).slice(2, 7)}`;

/** Inserts a user, profile and handle directly (no password, no email). */
export async function mkUser(o: { role?: SiteRole | undefined; verified?: boolean | undefined; status?: UserStatus | undefined; profile?: Partial<Prisma.ProfileCreateWithoutUserInput> | undefined } = {}): Promise<U> {
  const username = uniq("u");
  const u = await db.user.create({
    data: {
      username,
      email: `${username}@authz.test`,
      emailVerifiedAt: o.verified === false ? null : new Date(),
      role: o.role ?? "USER",
      status: o.status ?? "ACTIVE",
      profile: { create: { displayName: `Name ${username}`, headline: `Headline ${username}`, ...o.profile } },
      handle: { create: { handle: username } },
    },
  });
  const viewer: U = {
    id: u.id, username: u.username, role: u.role, status: u.status, emailVerified: !!u.emailVerifiedAt,
    email: u.email, displayName: `Name ${username}`, avatarKey: null, avatarArt: null, headline: null,
    twoFactorEnabled: false,
  };
  if (!isStaff(u)) return viewer;
  // Staff powers need two-factor on and a recent code (SEC-09): the matrix's STAFF columns describe staff
  // who have enrolled and stepped up. The secret is never read here. The getter keeps the step-up fresh
  // for the whole run; signIn (harness.ts) does the same for staff sessions.
  await db.twoFactor.create({ data: { userId: u.id, secret: "authz-fixture", enabledAt: new Date() } });
  viewer.twoFactorEnabled = true;
  return Object.defineProperty(viewer, "twoFactorVerifiedAt", { get: () => new Date(), enumerable: true });
}

/** Memoizes an async fixture for the whole run. */
export function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= fn());
}

export const block = (blockerId: string, blockedId: string) => db.block.create({ data: { blockerId, blockedId } });

export async function connect(a: string, b: string) {
  const [userAId, userBId] = a < b ? [a, b] : [b, a];
  await db.connection.create({ data: { userAId, userBId, requesterId: a, status: "ACCEPTED", respondedAt: new Date() } });
}

// ───────────── Organizations ─────────────

export type OrgLadder = Awaited<ReturnType<typeof mkOrg>>;

/** An organization with an OWNER, ADMIN, EDITOR and MEMBER. */
export async function mkOrg(o: { status?: EntityStatus } = {}) {
  const [OWN, ADM, EDT, MEM] = await Promise.all([mkUser(), mkUser(), mkUser(), mkUser()]);
  const slug = uniq("org");
  const org = await db.organization.create({
    data: {
      slug, name: `Org ${slug}`, status: o.status ?? "ACTIVE", createdById: OWN.id,
      members: { create: [{ userId: OWN.id, role: "OWNER" }, { userId: ADM.id, role: "ADMIN" }, { userId: EDT.id, role: "EDITOR" }, { userId: MEM.id, role: "MEMBER" }] },
      handle: { create: { handle: slug } },
    },
  });
  return { org, OWN, ADM, EDT, MEM };
}

// ───────────── Projects ─────────────

export type ProjectLadder = Awaited<ReturnType<typeof mkProject>>;

/**
 * A project with direct OWNER/ADMIN/EDITOR/MEMBER and, by default, an owning organization
 * whose OWNER/ADMIN (delegated project OWNER, #51), EDITOR (delegated EDITOR) and MEMBER (no
 * project role) have no direct membership. The direct OWNER on an org project stands for
 * data created before the org_owned_projects migration.
 */
export async function mkProject(o: { visibility?: ProjectVisibility; status?: EntityStatus; org?: boolean } = {}) {
  const ladder = o.org === false ? null : await mkOrg();
  const [OWN, ADM, EDT, MEM] = await Promise.all([mkUser(), mkUser(), mkUser(), mkUser()]);
  const slug = uniq("prj");
  const project = await db.project.create({
    data: {
      slug, name: `Project ${slug}`, summary: "A project used by the authorization matrix tests",
      visibility: o.visibility ?? "PUBLIC", status: o.status ?? "ACTIVE", createdById: OWN.id,
      organizationId: ladder?.org.id ?? null,
      members: { create: [{ userId: OWN.id, role: "OWNER" }, { userId: ADM.id, role: "ADMIN" }, { userId: EDT.id, role: "EDITOR" }, { userId: MEM.id, role: "MEMBER" }] },
      handle: { create: { handle: slug } },
    },
  });
  return {
    project, org: ladder?.org ?? null, OWN, ADM, EDT, MEM,
    OD_OWN: ladder?.OWN ?? null, OD_ADM: ladder?.ADM ?? null, OD_EDT: ladder?.EDT ?? null, O_MEM: ladder?.MEM ?? null,
  };
}

/** Project subjects of the matrix (§4) → fixture accounts. P-EDT includes the delegated org EDITOR; O-ADM/O-OWN are the org's delegated owners. */
export const PROJECT_SUBJECTS: Record<string, string[]> = {
  "O-MEM": ["O_MEM"],
  "P-MEM": ["MEM"],
  "P-EDT": ["EDT", "OD_EDT"],
  "P-ADM": ["ADM"],
  "P-OWN": ["OWN"],
  "O-ADM": ["OD_ADM"],
  "O-OWN": ["OD_OWN"],
  STAFF: ["MOD", "ADMIN"],
};

export const ORG_SUBJECTS: Record<string, string[]> = {
  "O-MEM": ["MEM"],
  "O-EDT": ["EDT"],
  "O-ADM": ["ADM"],
  "O-OWN": ["OWN"],
  "STAFF (no role)": ["MOD", "ADMIN"],
};

const staff = once(async () => ({ MOD: await mkUser({ role: "MODERATOR" }), ADMIN: await mkUser({ role: "ADMIN" }) }));

/** Resolves a fixture key (OWN, OD_ADM, MBR, MOD, …) against a ladder. */
export async function who<T extends Record<string, unknown>>(ladder: T, key: string): Promise<U> {
  if (key === "MOD" || key === "ADMIN") return (await staff())[key];
  if (key === "MBR") return mkUser();
  const u = ladder[key];
  if (!u) throw new Error(`fixture has no ${key}`);
  return u as U;
}

// ───────────── Opportunities, posts ─────────────

export async function mkOpportunity(data: Partial<Prisma.OpportunityUncheckedCreateInput> & { createdById: string }) {
  return db.opportunity.create({
    data: {
      title: "Frontend developer", position: "frontend-developer",
      description: "Help us build the web interface in React and TypeScript.",
      category: "ENGINEERING", collaborationType: "VOLUNTEER", status: "OPEN", publishedAt: new Date(),
      ...data,
    },
  });
}

export const mkPost = (data: Partial<Prisma.PostUncheckedCreateInput> & { authorId: string }) =>
  db.post.create({ data: { body: "Hello from the matrix", ...data } });

/** Opportunity form input accepted by createOpportunity/updateOpportunity. */
export const oppInput = (owner: string, extra: Record<string, unknown> = {}) => ({
  owner,
  position: "frontend-developer",
  title: "Frontend developer for the matrix",
  description: "Help us build the web interface in React and TypeScript.",
  category: "ENGINEERING" as const,
  collaborationType: "VOLUNTEER" as const,
  workMode: "REMOTE" as const,
  compensationType: "NONE" as const,
  skills: ["React"],
  topics: [],
  publish: true,
  ...extra,
}) as never;
