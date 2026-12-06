/** §3 Organization (ORG) and §4 Project (PRJ). */
import { db } from "@/server/db";
import {
  createOrganization, getOrganizationPage, removeOrgMember, setOrganizationArchived, transferOrgOwnership, updateOrgMemberRole, updateOrganization,
} from "@/server/organizations";
import {
  addProjectImage, createProject, getProjectPage, removeProjectImage, removeProjectMember, setProjectArchived, transferProjectOwnership,
  updateProject, updateProjectMember,
} from "@/server/projects";
import { cancelInvitation, inviteToOrganization, inviteToProject } from "@/server/invitations";
import { createPost, deleteComment, deletePost } from "@/server/posts";
import { createOpportunity } from "@/server/opportunities";
import { applyToOpportunity } from "@/server/applications";
import { follow } from "@/server/social/graph";
import { requestPartnership, respondToPartnership } from "@/server/partnerships";
import {
  archiveOrgAction, archiveProjectAction, cancelInvitationAction, createOrganizationAction, createProjectAction, inviteToOrgAction, inviteToProjectAction,
  removeOrgMemberAction, removeProjectImageAction, removeProjectMemberAction, requestPartnershipAction, transferOrgAction, transferProjectAction,
  updateOrgMemberAction, updateOrganizationAction, updateProjectAction, updateProjectMemberAction,
} from "@/app/actions/teams";
import { createPostAction, deletePostAction, followAction } from "@/app/actions/social";
import { applyAction, createOpportunityAction } from "@/app/actions/opportunities";
import ManageOrgPage from "@/app/(app)/orgs/[slug]/manage/page";
import ManageProjectPage from "@/app/(app)/projects/[slug]/manage/page";
import { act, pageOutcome, pageProps, view, type Outcome } from "../harness";
import {
  ORG_SUBJECTS, PROJECT_SUBJECTS, mkOpportunity, mkOrg, mkPost, mkProject, mkUser, oppInput, uniq, who, type OrgLadder, type ProjectLadder, type U,
} from "../world";
import { same, withSubjects, type ProbeTable } from "./types";
import type { MemberRole } from "@/generated/prisma/enums";

type OrgOpts = Parameters<typeof mkOrg>[0];
type ProjectOpts = Parameters<typeof mkProject>[0];

/** Builds a fresh organization ladder and runs `fn` as fixture account `key` (null for ANON). */
async function asOrg(key: string, fn: (L: OrgLadder, actor: U | null) => Promise<Outcome>, o?: OrgOpts) {
  const L = await mkOrg(o);
  return fn(L, key === "ANON" ? null : await who(L, key));
}

async function asProject(key: string, fn: (L: ProjectLadder, actor: U | null) => Promise<Outcome>, o?: ProjectOpts) {
  const L = await mkProject(o);
  return fn(L, key === "ANON" ? null : await who(L, key));
}

const orgInput = (slug: string) => ({ name: "Renamed organization", slug, type: "COMPANY" as const, tags: [] });

export const projectInput = (p: { slug: string; visibility: "PUBLIC" | "PRIVATE"; organizationId: string | null }, extra: Record<string, unknown> = {}) => ({
  name: "Renamed project",
  slug: p.slug,
  summary: "A project used by the authorization matrix tests",
  category: "WEB" as const,
  stage: "IDEA" as const,
  visibility: p.visibility,
  isOpenSource: false,
  acceptsBeginners: false,
  organizationId: p.organizationId ?? undefined,
  tech: [],
  topics: [],
  ...extra,
}) as never;

const addMember = (organizationId: string, role: MemberRole) =>
  mkUser().then(async (u) => (await db.organizationMember.create({ data: { organizationId, userId: u.id, role } }), u));
const addProjectMember = (projectId: string, role: MemberRole) =>
  mkUser().then(async (u) => (await db.projectMember.create({ data: { projectId, userId: u.id, role } }), u));

const pendingInvitation = (data: { organizationId?: string; projectId?: string; inviterId: string }) =>
  mkUser().then((u) => db.invitation.create({ data: { type: data.projectId ? "PROJECT_MEMBER" : "ORG_MEMBER", inviteeId: u.id, role: "MEMBER", expiresAt: new Date(Date.now() + 86_400_000), ...data } }));

// ───────────── §3 Organization ─────────────

const org: ProbeTable = withSubjects({ ...ORG_SUBJECTS, MBR: ["MBR"] }, {
  "ORG-01": {
    gate: { action: createOrganizationAction },
    run: (k) => asOrg(k, (_L, a) => act(() => createOrganization(a!, { name: "New organization", slug: uniq("neworg"), type: "COMPANY", tags: [] }))),
  },
  "ORG-02": { run: (k) => asOrg(k, (L, a) => view(() => getOrganizationPage(a, L.org.slug))) },
  "ORG-03": { run: (k) => asOrg(k, (L, a) => view(() => getOrganizationPage(a, L.org.slug)), { status: "ARCHIVED" }) },
  "ORG-04": { run: (k) => asOrg(k, (L, a) => view(() => getOrganizationPage(a, L.org.slug)), { status: "REMOVED" }) },
  "ORG-05": {
    run: (k) => asOrg(k, async (L, a) => {
      const p = await db.project.create({ data: { slug: uniq("priv"), name: "Private org project", summary: "Hidden", visibility: "PRIVATE", organizationId: L.org.id } });
      const page = await getOrganizationPage(a, L.org.slug);
      return page?.projects.some((x) => x.id === p.id) ? "A" : "N";
    }),
  },
  "ORG-06": {
    gate: { page: () => ManageOrgPage(pageProps({ slug: "any-org" })) },
    run: (k) => asOrg(k, (L, a) => pageOutcome(a, () => ManageOrgPage(pageProps({ slug: L.org.slug })))),
  },
  "ORG-07": {
    gate: { action: updateOrganizationAction },
    run: (k) => asOrg(k, (L, a) => act(() => updateOrganization(a!, L.org.id, orgInput(L.org.slug)))),
  },
  "ORG-08": {
    gate: { action: updateOrganizationAction },
    run: (k) => asOrg(k, (L, a) => act(() => updateOrganization(a!, L.org.id, orgInput(uniq("slug"))))),
  },
  "ORG-09": {
    gate: { action: inviteToOrgAction },
    run: (k) => asOrg(k, async (L, a) => {
      const [m, e] = await Promise.all([mkUser(), mkUser()]);
      return same([
        await act(() => inviteToOrganization(a!, L.org.id, { username: m.username, role: "MEMBER" })),
        await act(() => inviteToOrganization(a!, L.org.id, { username: e.username, role: "EDITOR" })),
      ]);
    }),
  },
  "ORG-10": {
    gate: { action: inviteToOrgAction },
    run: (k) => asOrg(k, async (L, a) => {
      const u = await mkUser();
      return act(() => inviteToOrganization(a!, L.org.id, { username: u.username, role: "ADMIN" }));
    }),
  },
  "ORG-11": {
    gate: { action: inviteToOrgAction },
    run: (k) => asOrg(k, async (L, a) => {
      const u = await mkUser();
      return act(() => inviteToOrganization(a!, L.org.id, { username: u.username, role: "OWNER" }));
    }),
  },
  "ORG-12": {
    gate: { action: updateOrgMemberAction },
    run: (k) => asOrg(k, async (L, a) => {
      const [te, tm] = await Promise.all([addMember(L.org.id, "EDITOR"), addMember(L.org.id, "MEMBER")]);
      return same([
        await act(() => updateOrgMemberRole(a!, L.org.id, te.id, "MEMBER")),
        await act(() => updateOrgMemberRole(a!, L.org.id, tm.id, "EDITOR")),
      ]);
    }),
  },
  "ORG-13": {
    gate: { action: updateOrgMemberAction },
    run: (k) => asOrg(k, async (L, a) => {
      const [ta, tm] = await Promise.all([addMember(L.org.id, "ADMIN"), addMember(L.org.id, "MEMBER")]);
      return same([
        await act(() => updateOrgMemberRole(a!, L.org.id, ta.id, "MEMBER")),
        await act(() => updateOrgMemberRole(a!, L.org.id, tm.id, "ADMIN")),
      ]);
    }),
  },
  "ORG-14": {
    gate: { action: updateOrgMemberAction },
    run: (k) => asOrg(k, async (L, a) => {
      const tm = await addMember(L.org.id, "MEMBER");
      return same([
        await act(() => updateOrgMemberRole(a!, L.org.id, tm.id, "OWNER")),
        await act(() => updateOrgMemberRole(a!, L.org.id, a!.id, "MEMBER")),
      ]);
    }),
  },
  "ORG-15": {
    gate: { action: removeOrgMemberAction },
    run: (k) => asOrg(k, async (L, a) => {
      // A target one rank below the actor (a MEMBER for everyone else).
      const below: MemberRole[] = k === "OWN" ? ["ADMIN", "MEMBER"] : k === "ADM" ? ["EDITOR", "MEMBER"] : ["MEMBER"];
      const outcomes = [];
      for (const role of below) {
        const t = await addMember(L.org.id, role);
        outcomes.push(await act(() => removeOrgMember(a!, L.org.id, t.id)));
      }
      return same(outcomes);
    }),
  },
  "ORG-16": {
    gate: { action: removeOrgMemberAction },
    run: (k) => asOrg(k, (L, a) => act(() => removeOrgMember(a!, L.org.id, a!.id))),
  },
  "ORG-17": {
    gate: { action: transferOrgAction },
    run: (k) => asOrg(k, (L, a) => act(() => transferOrgOwnership(a!, L.org.id, L.MEM.id === a!.id ? L.EDT.id : L.MEM.id))),
  },
  "ORG-18": {
    gate: { action: archiveOrgAction },
    run: async (k) => same([
      await asOrg(k, (L, a) => act(() => setOrganizationArchived(a!, L.org.id, true))),
      await asOrg(k, (L, a) => act(() => setOrganizationArchived(a!, L.org.id, false)), { status: "ARCHIVED" }),
    ]),
  },
  "ORG-19": {
    gate: { action: cancelInvitationAction },
    run: (k) => asOrg(k, async (L, a) => {
      const inv = await pendingInvitation({ organizationId: L.org.id, inviterId: L.OWN.id });
      return act(() => cancelInvitation(a!, inv.id));
    }),
  },
  "ORG-20": {
    gate: { action: createPostAction },
    run: (k) => asOrg(k, async (L, a) => same([
      await act(() => createPost(a!, { actingAs: `org:${L.org.id}`, type: "TEXT", body: "Posting as the org", imageKeys: [] })),
      await act(() => createOpportunity(a!, oppInput(`org:${L.org.id}`), { announce: false })),
    ])),
  },
  "ORG-21": {
    gate: { action: applyAction },
    run: (k) => asOrg(k, async (L, a) => {
      const creator = await mkUser();
      const o = await mkOpportunity({ createdById: creator.id });
      return act(() => applyToOpportunity(a!, { opportunityId: o.id, message: "Applying on behalf of the organization.", organizationId: L.org.id }));
    }),
  },
  "ORG-22": {
    gate: { action: createProjectAction },
    run: (k) => asOrg(k, (L, a) => act(() => createProject(a!, projectInput({ slug: uniq("orgprj"), visibility: "PUBLIC", organizationId: L.org.id })))),
  },
  "ORG-23": {
    gate: { action: updateProjectAction },
    run: (k) => asOrg(k, async (L, a) => {
      // The actor owns a personal project and tries to attach it to the organization.
      const p = await db.project.create({ data: { slug: uniq("own"), name: "Own project", summary: "Personal", members: { create: { userId: a!.id, role: "OWNER" } } } });
      return act(() => updateProject(a!, p.id, projectInput({ slug: p.slug, visibility: "PUBLIC", organizationId: L.org.id })));
    }),
  },
  "ORG-24": {
    gate: { action: followAction },
    run: (k) => asOrg(k, (L, a) => act(() => follow(a!, { organizationId: L.org.id }))),
  },
  "ORG-25": {
    gate: { action: requestPartnershipAction },
    run: (k) => asOrg(k, async (L, a) => {
      const other = await mkOrg();
      const incoming = await mkOrg();
      const req = await requestPartnership(incoming.OWN, { organizationId: incoming.org.id }, { organizationId: L.org.id });
      return same([
        await act(() => requestPartnership(a!, { organizationId: L.org.id }, { organizationId: other.org.id })),
        await act(() => respondToPartnership(a!, req.id, true)),
      ]);
    }),
  },
  "ORG-26": {
    gate: { action: deletePostAction },
    run: (k) => asOrg(k, async (L, a) => {
      // Content published as the org by another editor, commented on by an outsider.
      const author = await addMember(L.org.id, "EDITOR");
      const commenter = await mkUser();
      const [p1, p2] = await Promise.all([mkPost({ authorId: author.id, organizationId: L.org.id }), mkPost({ authorId: author.id, organizationId: L.org.id })]);
      const c = await db.comment.create({ data: { postId: p2.id, authorId: commenter.id, body: "A comment" } });
      return same([await act(() => deletePost(a!, p1.id)), await act(() => deleteComment(a!, c.id))]);
    }),
  },
});

// ───────────── §4 Project ─────────────

const asPublic = (k: string, fn: (L: ProjectLadder, a: U | null) => Promise<Outcome>) => asProject(k, fn);
const pIn = (L: ProjectLadder, extra: Record<string, unknown> = {}) =>
  projectInput({ slug: L.project.slug, visibility: L.project.visibility, organizationId: L.project.organizationId }, extra);

async function ownedMedia(ownerId: string) {
  const key = `2026/${uniq("matrixmediakey")}aaaaaaaaaaaaaaaaaaaa.webp`;
  await db.mediaAsset.create({ data: { key, ownerId, mimeType: "image/webp", sizeBytes: 1 } });
  return key;
}

const project: ProbeTable = withSubjects({ ...PROJECT_SUBJECTS, MBR: ["MBR"] }, {
  "PRJ-01": { run: (k) => asPublic(k, (L, a) => view(() => getProjectPage(a, L.project.slug))) },
  "PRJ-02": { run: (k) => asProject(k, (L, a) => view(() => getProjectPage(a, L.project.slug)), { visibility: "PRIVATE" }) },
  "PRJ-03": { run: (k) => asProject(k, (L, a) => view(() => getProjectPage(a, L.project.slug)), { status: "ARCHIVED" }) },
  "PRJ-04": { run: (k) => asProject(k, (L, a) => view(() => getProjectPage(a, L.project.slug)), { status: "REMOVED" }) },
  "PRJ-05": {
    run: (k) => asPublic(k, async (L, a) => {
      const drafts = await Promise.all((["DRAFT", "CLOSED", "FILLED"] as const).map((status) => mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id, status })));
      const page = await getProjectPage(a, L.project.slug);
      const seen = drafts.map((d) => (page?.opportunities.some((o) => o.id === d.id) ? "A" : "N"));
      return same(seen);
    }),
  },
  "PRJ-06": {
    gate: { page: () => ManageProjectPage(pageProps({ slug: "any-project" })) },
    run: (k) => asPublic(k, (L, a) => pageOutcome(a, () => ManageProjectPage(pageProps({ slug: L.project.slug })))),
  },
  "PRJ-07": { gate: { action: updateProjectAction }, run: (k) => asPublic(k, (L, a) => act(() => updateProject(a!, L.project.id, pIn(L)))) },
  "PRJ-08": {
    gate: { action: updateProjectAction },
    run: (k) => asProject(k, (L, a) => act(() => updateProject(a!, L.project.id, pIn(L))), { visibility: "PRIVATE" }),
  },
  "PRJ-09": {
    gate: { action: updateProjectAction },
    run: (k) => asPublic(k, (L, a) => act(() => updateProject(a!, L.project.id, pIn(L, { visibility: "PRIVATE" })))),
  },
  "PRJ-10": {
    gate: { action: updateProjectAction },
    run: (k) => asPublic(k, (L, a) => act(() => updateProject(a!, L.project.id, pIn(L, { slug: uniq("newslug") })))),
  },
  "PRJ-11": {
    gate: { action: updateProjectAction },
    run: (k) => asPublic(k, async (L, a) => {
      // Every actor is an EDITOR of the target org, so only the project-side rule decides.
      const target = await mkOrg();
      await db.organizationMember.create({ data: { organizationId: target.org.id, userId: a!.id, role: "EDITOR" } });
      return act(() => updateProject(a!, L.project.id, pIn(L, { organizationId: target.org.id })));
    }),
  },
  "PRJ-12": {
    gate: { action: updateProjectAction },
    run: (k) => asPublic(k, (L, a) => act(() => updateProject(a!, L.project.id, pIn(L, { organizationId: undefined })))),
  },
  "PRJ-13": {
    gate: { action: removeProjectImageAction },
    run: (k) => asPublic(k, async (L, a) => {
      const existing = await db.projectImage.create({ data: { projectId: L.project.id, key: await ownedMedia(L.OWN.id), position: 0 } });
      const key = await ownedMedia(a!.id);
      return same([await act(() => addProjectImage(a!, L.project.id, key)), await act(() => removeProjectImage(a!, L.project.id, existing.id))]);
    }),
  },
  "PRJ-14": {
    gate: { action: inviteToProjectAction },
    run: (k) => asPublic(k, async (L, a) => {
      const [m, e] = await Promise.all([mkUser(), mkUser()]);
      return same([
        await act(() => inviteToProject(a!, L.project.id, { username: m.username, role: "MEMBER" })),
        await act(() => inviteToProject(a!, L.project.id, { username: e.username, role: "EDITOR" })),
      ]);
    }),
  },
  "PRJ-15": {
    gate: { action: inviteToProjectAction },
    run: (k) => asPublic(k, async (L, a) => {
      const u = await mkUser();
      return act(() => inviteToProject(a!, L.project.id, { username: u.username, role: "ADMIN" }));
    }),
  },
  "PRJ-16": {
    gate: { action: updateProjectMemberAction },
    run: (k) => asPublic(k, async (L, a) => {
      const [te, tm] = await Promise.all([addProjectMember(L.project.id, "EDITOR"), addProjectMember(L.project.id, "MEMBER")]);
      return same([
        await act(() => updateProjectMember(a!, L.project.id, tm.id, { role: "EDITOR" })),
        await act(() => updateProjectMember(a!, L.project.id, te.id, { title: "Designer" })),
      ]);
    }),
  },
  "PRJ-17": {
    gate: { action: updateProjectMemberAction },
    run: (k) => asPublic(k, async (L, a) => {
      const [ta, tm] = await Promise.all([addProjectMember(L.project.id, "ADMIN"), addProjectMember(L.project.id, "MEMBER")]);
      return same([
        await act(() => updateProjectMember(a!, L.project.id, ta.id, { role: "MEMBER" })),
        await act(() => updateProjectMember(a!, L.project.id, tm.id, { role: "ADMIN" })),
      ]);
    }),
  },
  "PRJ-18": {
    gate: { action: updateProjectMemberAction },
    run: (k) => asPublic(k, async (L, a) => {
      const tm = await addProjectMember(L.project.id, "MEMBER");
      const outcomes = [await act(() => updateProjectMember(a!, L.project.id, tm.id, { role: "OWNER" }))];
      // Only direct members have a role of their own to change.
      if (!k.startsWith("OD_")) outcomes.push(await act(() => updateProjectMember(a!, L.project.id, a!.id, { role: "MEMBER" })));
      return same(outcomes);
    }),
  },
  "PRJ-19": {
    gate: { action: removeProjectMemberAction },
    run: (k) => asPublic(k, async (L, a) => {
      const below: MemberRole[] = ["OWN", "OD_ADM", "OD_OWN"].includes(k) ? ["ADMIN", "MEMBER"] : k === "ADM" ? ["EDITOR", "MEMBER"] : ["MEMBER"];
      const outcomes = [];
      for (const role of below) {
        const t = await addProjectMember(L.project.id, role);
        outcomes.push(await act(() => removeProjectMember(a!, L.project.id, t.id)));
      }
      return same(outcomes);
    }),
  },
  "PRJ-20": {
    gate: { action: removeProjectMemberAction },
    run: (k) => asPublic(k, (L, a) => act(() => removeProjectMember(a!, L.project.id, L.OWN.id))),
  },
  "PRJ-21": {
    gate: { action: removeProjectMemberAction },
    // Leaving is for direct members: delegated org roles have no membership to leave.
    subjects: { "P-EDT": ["EDT"], "P-ADM": ["ADM"] },
    run: (k) => asPublic(k, (L, a) => act(() => removeProjectMember(a!, L.project.id, a!.id))),
  },
  "PRJ-22": {
    gate: { action: transferProjectAction },
    run: (k) => asPublic(k, (L, a) => act(() => transferProjectOwnership(a!, L.project.id, L.MEM.id === a!.id ? L.EDT.id : L.MEM.id))),
  },
  "PRJ-32": {
    gate: { action: transferProjectAction },
    // A personal project: no owning organization, so no delegated roles.
    subjects: { "P-EDT": ["EDT"], "P-ADM": ["ADM"] },
    run: (k) => asProject(k, (L, a) => act(() => transferProjectOwnership(a!, L.project.id, L.MEM.id === a!.id ? L.EDT.id : L.MEM.id)), { org: false }),
  },
  "PRJ-23": {
    gate: { action: archiveProjectAction },
    run: async (k) => same([
      await asPublic(k, (L, a) => act(() => setProjectArchived(a!, L.project.id, true))),
      await asProject(k, (L, a) => act(() => setProjectArchived(a!, L.project.id, false)), { status: "ARCHIVED" }),
    ]),
  },
  "PRJ-24": {
    gate: { action: cancelInvitationAction },
    run: (k) => asPublic(k, async (L, a) => {
      const inv = await pendingInvitation({ projectId: L.project.id, inviterId: L.OWN.id });
      return act(() => cancelInvitation(a!, inv.id));
    }),
  },
  "PRJ-25": {
    gate: { action: createPostAction },
    run: (k) => asPublic(k, (L, a) => act(() => createPost(a!, { actingAs: `project:${L.project.id}`, type: "PROJECT_UPDATE", body: "Posting as the project", imageKeys: [] }))),
  },
  "PRJ-26": {
    gate: { action: createOpportunityAction },
    run: (k) => asPublic(k, (L, a) => act(() => createOpportunity(a!, oppInput(`project:${L.project.id}`), { announce: false }))),
  },
  "PRJ-27": {
    gate: { action: createOpportunityAction },
    run: (k) => asProject(k, (L, a) => act(() => createOpportunity(a!, oppInput(`project:${L.project.id}`), { announce: false })), { visibility: "PRIVATE" }),
  },
  "PRJ-28": {
    gate: { action: followAction },
    run: (k) => asPublic(k, (L, a) => act(() => follow(a!, { projectId: L.project.id }))),
  },
  "PRJ-29": {
    gate: { action: requestPartnershipAction },
    run: (k) => asPublic(k, async (L, a) => {
      const [other, incoming] = await Promise.all([mkOrg(), mkOrg()]);
      const req = await requestPartnership(incoming.OWN, { organizationId: incoming.org.id }, { projectId: L.project.id });
      return same([
        await act(() => requestPartnership(a!, { projectId: L.project.id }, { organizationId: other.org.id })),
        await act(() => respondToPartnership(a!, req.id, true)),
      ]);
    }),
  },
  "PRJ-30": {
    gate: { action: deletePostAction },
    run: (k) => asPublic(k, async (L, a) => {
      const author = await addProjectMember(L.project.id, "EDITOR");
      const commenter = await mkUser();
      const [p1, p2] = await Promise.all([mkPost({ authorId: author.id, projectId: L.project.id }), mkPost({ authorId: author.id, projectId: L.project.id })]);
      const c = await db.comment.create({ data: { postId: p2.id, authorId: commenter.id, body: "A comment" } });
      return same([await act(() => deletePost(a!, p1.id)), await act(() => deleteComment(a!, c.id))]);
    }),
  },
  "PRJ-31": {
    gate: { action: createProjectAction },
    run: (k) => asPublic(k, (_L, a) => act(() => createProject(a!, projectInput({ slug: uniq("mine"), visibility: "PUBLIC", organizationId: null })))),
  },
});

export const orgProjectProbes: ProbeTable = { ...org, ...project };
