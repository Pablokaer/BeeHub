import "server-only";
import { findPosition, positionLabel } from "@/lib/positions";
import type { z } from "zod";
import type { OpportunityStatus } from "@/generated/prisma/enums";
import type { opportunitySchema } from "@/lib/validation";
import { fill } from "@/lib/i18n/text";
import { projectsEn, projectsPtBR } from "@/lib/i18n/messages/projects";
import type { Locale } from "@/lib/i18n/locales";
import { recipientLocale } from "./notification-text";
import { db, type Tx } from "./db";
import { audit } from "./audit";
import { recordFunnelEvent } from "./funnel";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { assertOrgPermission, assertProjectPermission, getOrgRole, getProjectRole, hasRank, projectRoleHolders, resolveActingAs, isBlockedWithAny } from "./authz";
import { setOpportunityTags, TagUsageChanges } from "./tags";
import { invalidateOpportunityMatchScores } from "./match-scores";
import { explainMatch } from "./matching";
import { enqueue, flushInlineJobs } from "./jobs/queue";
import { opportunityCardSelect, personSelect } from "./selects";
import { redactPeople } from "./person-visibility";
import { isAcceptingApplications, publicOpportunityWhere } from "./opportunity-visibility";
import { notify } from "./notifications";
import { assertVerified } from "./auth/verified";
import { hasStaffAccess, type Actor, type Viewer } from "./auth/types";
import { rateLimit } from "./security/rate-limit";
import { required } from "@/lib/invariant";

const PAID_COMPENSATION = new Set(["HOURLY", "FIXED", "SALARY", "STIPEND"]);
const PAID_COLLABS = new Set(["PAID", "FREELANCE"]);

type OpportunityInput = z.infer<typeof opportunitySchema>;

/** The service re-checks the position, so callers that skip the form schema get the same rule. */
function assertPosition(input: OpportunityInput) {
  if (!findPosition(input.position)) throw new ValidationError("Choose a position from the list", { position: "Choose a position from the list" });
}

const projectsText: Record<Locale, typeof projectsEn> = { en: projectsEn, "pt-BR": projectsPtBR };

/** The author's saved language (a signed-in `Viewer` carries it), English when unset. */
function authorLocale(actor: Actor | Viewer): Locale {
  return recipientLocale("locale" in actor ? actor.locale : null);
}

/** An empty title becomes the position's name, in the author's saved language (English when unset). */
function fields(input: OpportunityInput, actor: Actor) {
  const position = required(findPosition(input.position), "position checked by assertPosition");
  return {
    position: position.id,
    title: input.title?.trim() || positionLabel(position, authorLocale(actor)),
    description: input.description,
    category: input.category,
    collaborationType: input.collaborationType,
    workMode: input.workMode,
    location: input.workMode === "REMOTE" ? input.location ?? null : input.location ?? null,
    experienceLevel: input.experienceLevel ?? null,
    duration: input.duration ?? null,
    commitment: input.commitment ?? null,
    compensationType: input.compensationType,
    compensation: input.compensation ?? null,
    isPaid: PAID_COMPENSATION.has(input.compensationType) || PAID_COLLABS.has(input.collaborationType),
    deadline: input.deadline ?? null,
  };
}

type OpportunityOwnerRef = { id: string; projectId: string | null; organizationId: string | null; createdById: string | null };

/** Whether the actor can edit the opportunity and review its applications. */
export async function canManageOpportunity(actor: Pick<Actor, "id"> | null, o: OpportunityOwnerRef, tx: Tx = db) {
  if (!actor) return false;
  if (o.projectId) return hasRank(await getProjectRole(actor.id, o.projectId, tx), "EDITOR");
  if (o.organizationId) return hasRank(await getOrgRole(actor.id, o.organizationId, tx), "EDITOR");
  return o.createdById === actor.id;
}

export async function assertCanManageOpportunity(actor: Actor, opportunityId: string, tx: Tx = db) {
  const o = await tx.opportunity.findUnique({ where: { id: opportunityId }, select: { id: true, projectId: true, organizationId: true, createdById: true, status: true } });
  if (!o || o.status === "REMOVED") throw new NotFoundError("Opportunity not found.");
  if (!(await canManageOpportunity(actor, o, tx))) throw new ForbiddenError();
  return o;
}

/** Owners of an opportunity who should hear about applications. */
export async function opportunityManagers(o: OpportunityOwnerRef, tx: Tx = db): Promise<string[]> {
  if (o.projectId) {
    return projectRoleHolders(o.projectId, ["OWNER", "ADMIN", "EDITOR"], tx);
  }
  if (o.organizationId) {
    const rows = await tx.organizationMember.findMany({ where: { organizationId: o.organizationId, role: { in: ["OWNER", "ADMIN", "EDITOR"] } }, select: { userId: true } });
    return rows.map((r) => r.userId);
  }
  return o.createdById ? [o.createdById] : [];
}

/**
 * An opportunity can only be published or reopened while its owners are live: a project must be
 * public and active, an organization active. Personal opportunities have no owner entity to check.
 */
async function assertOwnersCanPublish(o: { projectId: string | null; organizationId: string | null }, hint = "") {
  if (o.projectId) {
    const p = await db.project.findUniqueOrThrow({ where: { id: o.projectId }, select: { visibility: true, status: true } });
    if (p.status !== "ACTIVE") throw new ValidationError("The project must be active to publish or reopen its opportunities.");
    if (p.visibility === "PRIVATE") throw new ValidationError(`Make the project public before publishing opportunities for it${hint}.`);
  }
  if (o.organizationId) {
    const org = await db.organization.findUniqueOrThrow({ where: { id: o.organizationId }, select: { status: true } });
    if (org.status !== "ACTIVE") throw new ValidationError("The organization must be active to publish or reopen its opportunities.");
  }
}

/** Applications that still wait on a decision, so their applicants should hear when the opportunity closes. */
const PENDING_APPLICATION = ["RECEIVED", "IN_REVIEW", "CONTACTED"] as const;

/**
 * Tells applicants still waiting on a decision that these opportunities have closed. The text
 * never says why: a moderation close reads exactly like an owner's, and passes no actor so the
 * moderator stays anonymous. Delivered through `notify`, so per-type preferences, the email
 * digest and its unsubscribe link apply as usual.
 */
export async function notifyPendingApplicantsOfClose(closed: { id: string; title: string }[], actorId: string | null) {
  if (closed.length === 0) return;
  const titles = new Map(closed.map((o) => [o.id, o.title]));
  const pending = await db.application.findMany({
    where: { opportunityId: { in: [...titles.keys()] }, status: { in: [...PENDING_APPLICATION] } },
    select: { applicantId: true, opportunityId: true },
  });
  for (const a of pending) {
    await notify({
      userId: a.applicantId,
      type: "APPLICATION_STATUS",
      actorId,
      href: "/applications",
      text: { key: "opportunityClosed", values: { title: titles.get(a.opportunityId) } },
    });
  }
}

/**
 * Closes every OPEN opportunity of a project or organization that is going private, being
 * archived or being removed by a moderator (`{ project: { organizationId } }` targets the
 * projects an organization owns), and tells applicants still waiting on a decision. A
 * moderation close passes `actorId: null`.
 */
export async function closeOpenOpportunities(
  owner: { projectId: string } | { organizationId: string } | { project: { organizationId: string } },
  actorId: string | null,
) {
  const closed = await db.opportunity.updateManyAndReturn({
    where: { ...owner, status: "OPEN" },
    data: { status: "CLOSED", closedAt: new Date() },
    select: { id: true, title: true },
  });
  await notifyPendingApplicantsOfClose(closed, actorId);
}

export async function createOpportunity(actor: Actor, input: OpportunityInput, opts: { announce?: boolean } = {}) {
  assertPosition(input);
  const owner = await resolveActingAs(actor, input.owner);
  const status: OpportunityStatus = input.publish ? "OPEN" : "DRAFT";
  if (status === "OPEN") {
    assertVerified(actor);
    await assertOwnersCanPublish(
      { projectId: owner.kind === "project" ? owner.projectId : null, organizationId: owner.kind === "org" ? owner.organizationId : null },
      ", or save this as a draft",
    );
    await rateLimit("opportunityPublish", actor.id);
  }
  if (input.deadline && input.deadline < new Date(Date.now() - 86400000)) throw new ValidationError(undefined, { deadline: "The deadline must be in the future" });

  const tagUsage = new TagUsageChanges();
  const opp = await db.$transaction(async (tx) => {
    const o = await tx.opportunity.create({
      data: {
        ...fields(input, actor),
        status,
        publishedAt: status === "OPEN" ? new Date() : null,
        createdById: actor.id,
        projectId: owner.kind === "project" ? owner.projectId : null,
        organizationId: owner.kind === "org" ? owner.organizationId : null,
      },
    });
    await setOpportunityTags(o.id, "SKILL", input.skills, tx, tagUsage);
    await setOpportunityTags(o.id, "TOPIC", input.topics, tx, tagUsage);
    if (status === "OPEN") await enqueueMatching(tx, o.id, actor.id);
    return o;
  });
  await tagUsage.apply();
  await audit({ actorId: actor.id, action: "opportunity.created", entityType: "Opportunity", entityId: opp.id, metadata: { status } });
  if (status === "OPEN") await afterPublish(actor, opp.id, opts.announce ?? true);
  return opp;
}

/** Queues the match notifications in the transaction that publishes the opportunity (once per opportunity). */
function enqueueMatching(tx: Tx, opportunityId: string, actorId: string) {
  return enqueue("notify-matching-members", { opportunityId, actorId }, { tx, dedupeKey: `matching:${opportunityId}` });
}

/** After the first publish: the feed announcement, then the queued match notifications when jobs run inline. */
async function afterPublish(actor: Actor, opportunityId: string, announce: boolean) {
  await recordFunnelEvent(actor.id, "OPPORTUNITY_PUBLISHED");
  const o = await db.opportunity.findUniqueOrThrow({ where: { id: opportunityId }, select: { title: true, collaborationType: true, projectId: true, organizationId: true } });
  if (announce) {
    const t = projectsText[authorLocale(actor)];
    await db.post.create({
      data: {
        authorId: actor.id,
        projectId: o.projectId,
        organizationId: o.organizationId,
        type: "OPPORTUNITY",
        opportunityId,
        // Stored post text, written once in the author's saved language.
        body: fill(t.stored.announcement, { title: o.title, collaboration: t.labels.collaboration[o.collaborationType] }),
      },
    });
  }
  await flushInlineJobs();
}

export async function updateOpportunity(actor: Actor, opportunityId: string, input: OpportunityInput) {
  assertPosition(input);
  const o = await assertCanManageOpportunity(actor, opportunityId);
  const wasPublished = o.status !== "DRAFT";
  const publishNow = !wasPublished && input.publish;
  if (publishNow) {
    assertVerified(actor);
    await assertOwnersCanPublish(o);
    await rateLimit("opportunityPublish", actor.id);
  }
  const tagUsage = new TagUsageChanges();
  await db.$transaction(async (tx) => {
    await tx.opportunity.update({
      where: { id: opportunityId },
      data: { ...fields(input, actor), ...(publishNow ? { status: "OPEN", publishedAt: new Date() } : {}) },
    });
    await setOpportunityTags(opportunityId, "SKILL", input.skills, tx, tagUsage);
    await setOpportunityTags(opportunityId, "TOPIC", input.topics, tx, tagUsage);
    await invalidateOpportunityMatchScores(opportunityId, tx);
    if (publishNow) await enqueueMatching(tx, opportunityId, actor.id);
  });
  await tagUsage.apply();
  await audit({ actorId: actor.id, action: "opportunity.updated", entityType: "Opportunity", entityId: opportunityId });
  if (publishNow) await afterPublish(actor, opportunityId, true);
}

const ALLOWED_STATUS: Record<OpportunityStatus, OpportunityStatus[]> = {
  DRAFT: ["OPEN", "ARCHIVED"],
  OPEN: ["CLOSED", "FILLED", "ARCHIVED"],
  CLOSED: ["OPEN", "FILLED", "ARCHIVED"],
  FILLED: ["OPEN", "CLOSED", "ARCHIVED"],
  ARCHIVED: ["CLOSED"],
  REMOVED: [],
};

/** Close, reopen, mark filled or archive. Archiving keeps the opportunity and all applications. */
export async function setOpportunityStatus(actor: Actor, opportunityId: string, status: OpportunityStatus) {
  const o = await assertCanManageOpportunity(actor, opportunityId);
  if (!ALLOWED_STATUS[o.status].includes(status)) throw new ValidationError(`This opportunity can't be moved from ${o.status.toLowerCase()} to ${status.toLowerCase()}.`);
  if (status === "OPEN") {
    assertVerified(actor);
    await assertOwnersCanPublish(o);
  }
  const firstPublish = o.status === "DRAFT" && status === "OPEN";
  if (firstPublish) await rateLimit("opportunityPublish", actor.id);
  await db.$transaction(async (tx) => {
    await tx.opportunity.update({
      where: { id: opportunityId },
      data: {
        status,
        ...(status === "OPEN" ? { closedAt: null, ...(firstPublish ? { publishedAt: new Date() } : {}) } : {}),
        ...(status === "CLOSED" || status === "FILLED" ? { closedAt: new Date() } : {}),
      },
    });
    if (firstPublish) await enqueueMatching(tx, opportunityId, actor.id);
  });
  await audit({ actorId: actor.id, action: "opportunity.status_changed", entityType: "Opportunity", entityId: opportunityId, metadata: { from: o.status, to: status } });
  if (firstPublish) await afterPublish(actor, opportunityId, true);
}

type OpportunityVisibilityRef = OpportunityOwnerRef & {
  status: OpportunityStatus;
  project: { visibility: string; status: string } | null;
  organization: { status: string } | null;
  createdBy: { status: string } | null;
};

/**
 * Whether a non-manager, non-staff viewer may open an opportunity: published, owner visible,
 * creator and managers not blocked either way. Shared by the detail page and the Proxy's 404 gate (src/server/entity-gate.ts).
 */
/**
 * Whether the viewer is on the team of the project that owns the opportunity (any role, direct
 * or delegated) and so may open its published opportunities even while the project is private
 * or archived, like the project page itself (OPP-05). Drafts stay with the managers.
 */
export async function isOpportunityVisibleToTeam(
  viewer: Pick<Viewer, "id"> | null,
  o: { status: OpportunityStatus; projectId: string | null; project: { status: string } | null },
) {
  if (!viewer || !o.projectId || !o.project) return false;
  if (o.status === "REMOVED" || o.status === "DRAFT" || o.project.status === "REMOVED") return false;
  return !!(await getProjectRole(viewer.id, o.projectId));
}

export async function isOpportunityVisibleToOutsider(viewer: Pick<Viewer, "id"> | null, o: OpportunityVisibilityRef) {
  if (o.status === "REMOVED" || o.status === "DRAFT") return false;
  if (o.project && (o.project.visibility !== "PUBLIC" || o.project.status !== "ACTIVE")) return false;
  if (o.organization && o.organization.status !== "ACTIVE") return false;
  if (o.createdBy && o.createdBy.status !== "ACTIVE" && !o.project && !o.organization) return false;
  // Same rule as applying: blocked either way with the creator or any current manager hides it.
  if (viewer && (await isBlockedWithAny(viewer.id, [...(o.createdById ? [o.createdById] : []), ...(await opportunityManagers(o))]))) return false;
  return true;
}

/** Detail view. Non-managers only see published opportunities of visible owners. */
export async function getOpportunity(viewer: Viewer | null, opportunityId: string) {
  const o = await db.opportunity.findUnique({
    where: { id: opportunityId },
    select: {
      ...opportunityCardSelect,
      description: true,
      duration: true,
      commitment: true,
      projectId: true,
      organizationId: true,
      createdById: true,
      filledById: true,
      project: { select: { id: true, slug: true, name: true, logoKey: true, summary: true, stage: true, visibility: true, status: true } },
      organization: { select: { id: true, slug: true, name: true, logoKey: true, tagline: true, status: true } },
      createdBy: { select: personSelect },
    },
  });
  if (!o || o.status === "REMOVED") return null;
  const canManage = await canManageOpportunity(viewer, o);
  if (!canManage && !hasStaffAccess(viewer) && !(await isOpportunityVisibleToTeam(viewer, o)) && !(await isOpportunityVisibleToOutsider(viewer, o))) return null;
  const [myApplication, match] = await Promise.all([
    viewer ? db.application.findUnique({ where: { opportunityId_applicantId: { opportunityId, applicantId: viewer.id } }, select: { id: true, status: true, createdAt: true } }) : null,
    viewer && !canManage ? explainMatch(viewer.id, opportunityId) : null,
  ]);
  return redactPeople(viewer, { opportunity: o, canManage, accepting: isAcceptingApplications(o), myApplication, match });
}

/** Opportunities the actor can manage: personal ones plus those of projects/orgs where they're editor+. */
export async function listManagedOpportunities(actor: Actor, opts: { status?: OpportunityStatus | "ALL" } = {}) {
  const [projects, orgs] = await Promise.all([
    db.projectMember.findMany({ where: { userId: actor.id, role: { in: ["OWNER", "ADMIN", "EDITOR"] } }, select: { projectId: true } }),
    db.organizationMember.findMany({ where: { userId: actor.id, role: { in: ["OWNER", "ADMIN", "EDITOR"] } }, select: { organizationId: true } }),
  ]);
  // Projects owned by orgs where the actor is admin/editor also count.
  const orgProjects = orgs.length
    ? await db.project.findMany({ where: { organizationId: { in: orgs.map((o) => o.organizationId) } }, select: { id: true } })
    : [];
  const projectIds = [...new Set([...projects.map((p) => p.projectId), ...orgProjects.map((p) => p.id)])];
  const status = opts.status && opts.status !== "ALL" ? { status: opts.status } : { status: { not: "REMOVED" as const } };
  return db.opportunity.findMany({
    where: {
      ...status,
      OR: [
        { projectId: null, organizationId: null, createdById: actor.id },
        { projectId: { in: projectIds } },
        { organizationId: { in: orgs.map((o) => o.organizationId) } },
      ],
    },
    orderBy: [{ updatedAt: "desc" }],
    select: {
      ...opportunityCardSelect,
      _count: { select: { applications: { where: { status: { not: "WITHDRAWN" } } } } },
    },
  });
}

export async function getOpportunityForEdit(actor: Actor, opportunityId: string) {
  await assertCanManageOpportunity(actor, opportunityId);
  return db.opportunity.findUniqueOrThrow({
    where: { id: opportunityId },
    include: { tags: { select: { kind: true, tag: { select: { name: true } } } }, project: { select: { name: true } }, organization: { select: { name: true } } },
  });
}

export async function latestOpportunities(viewer: Viewer | null, take = 6) {
  const rows = await db.opportunity.findMany({ where: publicOpportunityWhere(), orderBy: { publishedAt: "desc" }, take, select: opportunityCardSelect });
  return redactPeople(viewer, rows);
}

export { assertOrgPermission, assertProjectPermission };
