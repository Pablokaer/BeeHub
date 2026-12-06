/** §5 Opportunity (OPP) and §6 Application (APP). */
import { expect } from "vitest";
import { db } from "@/server/db";
import {
  canManageOpportunity, createOpportunity, getOpportunity, listManagedOpportunities, setOpportunityStatus, updateOpportunity,
} from "@/server/opportunities";
import { applyToOpportunity, listReceivedApplications, listSentApplications, updateApplicationStatus, withdrawApplication } from "@/server/applications";
import { searchOpportunities } from "@/server/search";
import { canMessage } from "@/server/messaging";
import { setUserTags, TagUsageChanges } from "@/server/tags";
import {
  applyAction, createOpportunityAction, setOpportunityStatusAction, updateApplicationStatusAction, updateOpportunityAction, withdrawApplicationAction,
} from "@/app/actions/opportunities";
import ManageOpportunitiesPage from "@/app/(app)/opportunities/manage/page";
import EditOpportunityPage from "@/app/(app)/opportunities/[id]/edit/page";
import SentApplicationsPage from "@/app/(app)/applications/page";
import ReceivedApplicationsPage from "@/app/(app)/applications/received/page";
import { act, pageOutcome, pageProps, view, type Outcome } from "../harness";
import { block, mkOpportunity, mkOrg, mkProject, mkUser, oppInput, uniq, who, type ProjectLadder, type U } from "../world";
import { drainJobs } from "../../helpers";
import { same, withSubjects, type ProbeTable } from "./types";
import type { EntityStatus, OpportunityStatus, ProjectVisibility } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";

const message = "I would love to help with this opportunity.";

type OppSetup = {
  opp?: Partial<Prisma.OpportunityUncheckedCreateInput>;
  project?: { visibility?: ProjectVisibility; status?: EntityStatus };
};

/**
 * A project-owned opportunity created by the project OWNER. Keys: ANON, MBR, BLK (blocked
 * with the creator), MEM (TEAM), EDT/OD_EDT (MGR, direct and delegated), MOD/ADMIN.
 */
async function asOpp(key: string, s: OppSetup, fn: (L: ProjectLadder, o: { id: string; title: string }, a: U | null) => Promise<Outcome>) {
  const L = await mkProject(s.project);
  const o = await mkOpportunity({ projectId: L.project.id, title: uniq("Opportunity "), ...s.opp, createdById: L.OWN.id });
  let a: U | null = null;
  if (key === "BLK") {
    a = await mkUser();
    await block(L.OWN.id, a.id);
  } else if (key !== "ANON") a = await who(L, key);
  return fn(L, o, a);
}

const OPP_SUBJECTS = { BLK: ["BLK"], TEAM: ["MEM"], MGR: ["EDT", "OD_EDT"], STAFF: ["MOD", "ADMIN"] };

const detail = (s: OppSetup) => (k: string) => asOpp(k, s, (_L, o, a) => view(() => getOpportunity(a as never, o.id)));
const apply = (s: OppSetup) => (k: string) =>
  asOpp(k, s, (_L, o, a) => (a ? act(() => applyToOpportunity(a, { opportunityId: o.id, message })) : view(() => getOpportunity(null, o.id))));
const statuses = (list: OpportunityStatus[], fn: (s: OppSetup) => (k: string) => Promise<Outcome>) => async (k: string) =>
  same(await Promise.all(list.map((status) => fn({ opp: { status } })(k))));

/** Searchable listing check: is the opportunity in search results for the viewer? */
async function inSearch(viewer: U | null, title: string) {
  return (await searchOpportunities(viewer as never, { q: title })).items.some((o) => o.title === title);
}

/** Sets a user's skills and applies the tag usage deltas, as the services do. */
async function tagUser(userId: string, skills: string[]) {
  const u = new TagUsageChanges();
  await setUserTags(userId, "SKILL", skills, db, u);
  await u.apply();
}

/** A candidate whose skills and preferences match an opportunity well enough to be notified. */
async function matchingCandidate(skills: string[], o: { role?: "USER" | "MODERATOR" } = {}) {
  const u = await mkUser({ role: o.role, profile: { availability: ["OPEN_TO_VOLUNTEER"], preferredCollabs: ["VOLUNTEER"], preferredWorkModes: ["REMOTE"] } });
  await tagUser(u.id, skills);
  return u;
}

const matchNotified = (userId: string, opportunityId: string) =>
  db.notification.count({ where: { userId, type: "OPPORTUNITY_MATCH", href: `/opportunities/${opportunityId}` } }).then((n) => n > 0);

const opp: ProbeTable = withSubjects(OPP_SUBJECTS, {
  "OPP-01": { run: detail({}) },
  "OPP-02": { run: detail({ opp: { status: "DRAFT", publishedAt: null } }) },
  "OPP-03": { run: statuses(["CLOSED", "FILLED", "ARCHIVED"], detail) },
  "OPP-04": { run: detail({ opp: { status: "REMOVED" } }) },
  "OPP-05": { run: async (k) => same([await detail({ project: { visibility: "PRIVATE" } })(k), await detail({ project: { status: "ARCHIVED" } })(k)]) },
  "OPP-06": {
    subjects: { MGR: ["EDT"] },
    run: async (k) => {
      const L = await mkOrg({ status: "ARCHIVED" });
      const o = await mkOpportunity({ createdById: L.OWN.id, organizationId: L.org.id });
      let a: U | null = null;
      if (k === "BLK") await block(L.OWN.id, (a = await mkUser()).id);
      else if (k !== "ANON") a = await who(L, k);
      return view(() => getOpportunity(a as never, o.id));
    },
  },
  "OPP-07": {
    run: async (k) => {
      const creator = await mkUser();
      const o = await mkOpportunity({ createdById: creator.id });
      let a: U | null = null;
      if (k === "BLK") await block(creator.id, (a = await mkUser()).id);
      else if (k !== "ANON") a = await who({}, k);
      await db.user.update({ where: { id: creator.id }, data: { status: "SUSPENDED" } });
      return view(() => getOpportunity(a as never, o.id));
    },
  },
  "OPP-08": {
    run: (k) => asOpp(k, {}, async (_L, o, a) => ((await inSearch(a, o.title)) ? "A" : "N")),
    custom: Object.fromEntries((["ANON", "MBR", "TEAM", "MGR", "STAFF"] as const).map((col) => [col, async () => {
      const keys = col === "ANON" ? ["ANON"] : col === "MBR" ? ["MBR"] : OPP_SUBJECTS[col];
      for (const k of keys) {
        // Listed: OPEN opportunity of an active public project.
        expect(await asOpp(k, {}, async (_L, o, a) => ((await inSearch(a, o.title)) ? "A" : "N")), k).toBe("A");
        // Not listed: drafts, private projects, past deadlines.
        expect(await asOpp(k, { opp: { status: "DRAFT" } }, async (_L, o, a) => ((await inSearch(a, o.title)) ? "A" : "N")), k).toBe("N");
        expect(await asOpp(k, { project: { visibility: "PRIVATE" } }, async (_L, o, a) => ((await inSearch(a, o.title)) ? "A" : "N")), k).toBe("N");
        expect(await asOpp(k, { opp: { deadline: new Date("2020-01-01") } }, async (_L, o, a) => ((await inSearch(a, o.title)) ? "A" : "N")), k).toBe("N");
        // F-14: a project opportunity disappears when its creator is no longer active.
        expect(await asOpp(k, {}, async (L, o, a) => {
          await db.user.update({ where: { id: L.OWN.id }, data: { status: "DEACTIVATED" } });
          return (await inSearch(a, o.title)) ? "A" : "N";
        }), `${k} (F-14)`).toBe("N");
      }
    }])),
  },
  "OPP-09": {
    gate: { action: createOpportunityAction },
    run: async (k) => act(async () => createOpportunity(await who({}, k), oppInput("user"), { announce: false })),
  },
  "OPP-10": {
    gate: { action: createOpportunityAction },
    run: (k) => asOpp(k, {}, (L, _o, a) => act(() => createOpportunity(a!, oppInput(`project:${L.project.id}`), { announce: false }))),
  },
  "OPP-11": {
    gate: { action: updateOpportunityAction },
    run: (k) => asOpp(k, {}, (L, o, a) => act(() => updateOpportunity(a!, o.id, oppInput(`project:${L.project.id}`)))),
  },
  "OPP-12": {
    gate: { action: updateOpportunityAction },
    run: (k) => asOpp(k, { opp: { status: "DRAFT", publishedAt: null } }, (L, o, a) => act(() => updateOpportunity(a!, o.id, oppInput(`project:${L.project.id}`, { publish: true })))),
  },
  "OPP-13": {
    gate: { action: setOpportunityStatusAction },
    run: (k) => asOpp(k, {}, (_L, o, a) => act(() => setOpportunityStatus(a!, o.id, "CLOSED"))),
  },
  "OPP-14": { gate: { action: applyAction }, run: apply({}) },
  "OPP-15": { run: statuses(["DRAFT", "REMOVED"], apply) },
  "OPP-16": { run: async (k) => same([await apply({ project: { visibility: "PRIVATE" } })(k), await apply({ project: { status: "ARCHIVED" } })(k)]) },
  "OPP-17": {
    gate: { action: applyAction },
    run: async (k) => same([
      await statuses(["CLOSED", "FILLED", "ARCHIVED"], apply)(k),
      await apply({ opp: { deadline: new Date("2020-01-01") } })(k),
    ]),
  },
  "OPP-18": {
    gate: { action: applyAction },
    run: async (k) => {
      const a = await who({}, k);
      const L = await mkOrg();
      const orgOpp = await mkOpportunity({ createdById: L.OWN.id, organizationId: L.org.id });
      await db.organization.update({ where: { id: L.org.id }, data: { status: "ARCHIVED" } });
      const creator = await mkUser();
      const personal = await mkOpportunity({ createdById: creator.id });
      await db.user.update({ where: { id: creator.id }, data: { status: "SUSPENDED" } });
      return same([
        await act(() => applyToOpportunity(a, { opportunityId: orgOpp.id, message })),
        await act(() => applyToOpportunity(a, { opportunityId: personal.id, message })),
      ]);
    },
  },
  "OPP-19": {
    gate: { action: applyAction },
    run: async () => {
      const L = await mkProject();
      const o = await mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id });
      const a = await mkUser();
      await block(L.EDT.id, a.id);
      return act(() => applyToOpportunity(a, { opportunityId: o.id, message }));
    },
  },
  "OPP-20": {
    gate: { page: () => ManageOpportunitiesPage(pageProps()) },
    run: (k) => asOpp(k, {}, async (_L, o, a) => ((await listManagedOpportunities(a!)).some((x) => x.id === o.id) ? "A" : "N")),
    custom: {
      MBR: async () => {
        const [me, other] = await Promise.all([mkUser(), mkUser()]);
        const [mine, theirs] = await Promise.all([mkOpportunity({ createdById: me.id }), mkOpportunity({ createdById: other.id })]);
        const ids = (await listManagedOpportunities(me)).map((o) => o.id);
        expect(ids).toContain(mine.id);
        expect(ids).not.toContain(theirs.id);
      },
      TEAM: async () => expect(await asOpp("MEM", {}, async (_L, _o, a) => String((await listManagedOpportunities(a!)).length))).toBe("0"),
      STAFF: async () => {
        for (const k of ["MOD", "ADMIN"]) {
          expect(await asOpp(k, {}, async (_L, o, a) => ((await listManagedOpportunities(a!)).some((x) => x.id === o.id) ? "A" : "N")), k).toBe("N");
        }
      },
    },
  },
  "OPP-21": {
    gate: { page: () => EditOpportunityPage(pageProps({ id: "missing" })) },
    run: (k) => asOpp(k, {}, (_L, o, a) => pageOutcome(a, () => EditOpportunityPage(pageProps({ id: o.id })))),
  },
  "OPP-22": {
    custom: {
      // The page renders the panel only when `canManage`; recommendCandidates has no auth of its own.
      MGR: async () => {
        for (const k of OPP_SUBJECTS.MGR) expect(await asOpp(k, {}, async (_L, o, a) => String((await getOpportunity(a as never, o.id))?.canManage)), k).toBe("true");
        for (const k of ["MBR", "MEM", "MOD"]) expect(await asOpp(k, {}, async (_L, o, a) => String((await getOpportunity(a as never, o.id))?.canManage)), k).toBe("false");
      },
    },
  },
  "OPP-23": {
    subjects: { BLK: ["BLK"] },
    // A matching member who blocked (or was blocked by) the publisher.
    run: async () => {
      const L = await mkProject();
      const skills = [uniq("S"), uniq("S"), uniq("S")];
      const c = await matchingCandidate(skills);
      await block(c.id, L.EDT.id);
      const o = await createOpportunity(L.EDT, oppInput(`project:${L.project.id}`, { skills }), { announce: false });
      await drainJobs(); // matching notifications are sent by the notify-matching-members job
      return (await matchNotified(c.id, o.id)) ? "A" : "N";
    },
    custom: Object.fromEntries((["MBR", "TEAM", "MGR", "STAFF"] as const).map((col) => [col, async () => {
      const L = await mkProject();
      const skills = [uniq("S"), uniq("S"), uniq("S")];
      const matched = await matchingCandidate(skills, { role: col === "STAFF" ? "MODERATOR" : "USER" });
      const unmatched = await matchingCandidate([uniq("Other")]);
      // Team members (any role) are excluded even when their skills match.
      const teammate = col === "TEAM" ? L.MEM : col === "MGR" ? L.ADM : null;
      if (teammate) await tagUser(teammate.id, skills);
      await db.profile.updateMany({ where: { userId: teammate?.id ?? "" }, data: { availability: ["OPEN_TO_VOLUNTEER"], preferredCollabs: ["VOLUNTEER"], preferredWorkModes: ["REMOTE"] } });
      const o = await createOpportunity(L.EDT, oppInput(`project:${L.project.id}`, { skills }), { announce: false });
      await drainJobs(); // matching notifications are sent by the notify-matching-members job
      if (teammate) expect(await matchNotified(teammate.id, o.id), "team member excluded").toBe(false);
      else {
        expect(await matchNotified(matched.id, o.id), "matched").toBe(true);
        expect(await matchNotified(unmatched.id, o.id), "not matched").toBe(false);
      }
    }])),
  },
  "OPP-25": {
    subjects: { MGR: ["EDT", "OD_EDT"] },
    run: (k) => asApplication(k, {}, async ({ app: application, applicant }, a) => {
      await block(applicant.id, a!.id);
      return act(() => updateApplicationStatus(a!, application.id, "IN_REVIEW"));
    }),
  },
  "OPP-24": {
    custom: {
      MGR: async () => {
        const L = await mkProject();
        const o = await mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id });
        const next = await mkOrg();
        await db.project.update({ where: { id: L.project.id }, data: { organizationId: next.org.id } });
        expect(await canManageOpportunity(next.EDT, o), "new org editor").toBe(true);
        expect(await canManageOpportunity(L.OD_EDT!, o), "old org editor").toBe(false);
      },
    },
  },
});

// ───────────── §6 Application ─────────────

/** An application by APPL to a project opportunity; keys as in asOpp plus APPL and OTHER. */
async function asApplication(key: string, s: OppSetup & { status?: Prisma.ApplicationCreateInput["status"] }, fn: (ctx: { L: ProjectLadder; app: { id: string }; applicant: U; o: { id: string } }, a: U | null) => Promise<Outcome>) {
  return asOpp(key === "APPL" || key === "OTHER" ? "MBR" : key, s, async (L, o, a) => {
    const applicant = key === "APPL" ? a! : await mkUser();
    const app = await db.application.create({ data: { opportunityId: o.id, applicantId: applicant.id, message, status: s.status ?? "RECEIVED" } });
    await db.applicationEvent.create({ data: { applicationId: app.id, actorId: L.EDT.id, toStatus: "IN_REVIEW", note: "Private reviewer note" } });
    return fn({ L, app, applicant, o }, a);
  });
}

const APP_SUBJECTS = { APPL: ["APPL"], MGR: ["EDT", "OD_EDT"], "Other MBR": ["OTHER"], "TEAM (non-manager)": ["MEM"], STAFF: ["MOD", "ADMIN"] };

const app: ProbeTable = withSubjects(APP_SUBJECTS, {
  "APP-01": {
    gate: { action: applyAction },
    run: (k) => asOpp(k === "APPL" || k === "OTHER" ? "MBR" : k, {}, (_L, o, a) => act(() => applyToOpportunity(a!, { opportunityId: o.id, message }))),
  },
  "APP-02": {
    gate: { action: applyAction },
    run: async () => {
      const [L, X] = await Promise.all([mkProject(), mkOrg()]);
      const o = await mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id });
      return act(() => applyToOpportunity(X.EDT, { opportunityId: o.id, message, organizationId: X.org.id }));
    },
  },
  "APP-03": {
    gate: { action: applyAction },
    run: (k) => asOpp(k === "APPL" || k === "OTHER" ? "MBR" : k, {}, async (_L, o, a) => {
      const X = await mkOrg();
      // The applicant is a MEMBER of the org; everyone else isn't a member at all.
      if (k === "APPL") await db.organizationMember.create({ data: { organizationId: X.org.id, userId: a!.id, role: "MEMBER" } });
      return act(() => applyToOpportunity(a!, { opportunityId: o.id, message, organizationId: X.org.id }));
    }),
  },
  "APP-04": {
    gate: { action: applyAction },
    run: (k) => asApplication(k, { status: "WITHDRAWN" }, ({ o }, a) => act(() => applyToOpportunity(a!, { opportunityId: o.id, message }))),
  },
  "APP-05": { gate: { action: withdrawApplicationAction }, run: (k) => asApplication(k, {}, ({ app }, a) => act(() => withdrawApplication(a!, app.id))) },
  "APP-06": { gate: { action: updateApplicationStatusAction }, run: (k) => asApplication(k, {}, ({ app }, a) => act(() => updateApplicationStatus(a!, app.id, "IN_REVIEW"))) },
  "APP-07": {
    gate: { action: updateApplicationStatusAction },
    run: async (k) => same([
      await asApplication(k, { opp: { status: "REMOVED" } }, ({ app }, a) => act(() => updateApplicationStatus(a!, app.id, "IN_REVIEW"))),
      await asApplication(k, { project: { status: "ARCHIVED" } }, ({ app }, a) => act(() => updateApplicationStatus(a!, app.id, "IN_REVIEW"))),
      await asApplication(k, { project: { status: "REMOVED" } }, ({ app }, a) => act(() => updateApplicationStatus(a!, app.id, "IN_REVIEW"))),
    ]),
  },
  "APP-08": {
    custom: {
      MGR: async () => {
        for (const k of APP_SUBJECTS.MGR) {
          await asApplication(k, {}, async ({ L, app: application, applicant }, a) => {
            await updateApplicationStatus(a!, application.id, "ACCEPTED");
            const m = await db.projectMember.findUnique({ where: { projectId_userId: { projectId: L.project.id, userId: applicant.id } } });
            expect(m?.role, k).toBe("MEMBER");
            return "A";
          });
        }
      },
    },
  },
  "APP-09": {
    gate: { page: () => SentApplicationsPage() },
    run: (k) => asApplication(k, {}, async ({ app: application }, a) => {
      const sent = await listSentApplications(a!);
      const mine = sent.find((s) => s.id === application.id);
      // The applicant sees the status timeline but never the reviewers' notes.
      expect(mine?.events.every((e) => !("note" in e))).toBe(true);
      return mine ? "A" : "N";
    }),
  },
  "APP-10": {
    gate: { page: () => ReceivedApplicationsPage(pageProps()) },
    run: (k) => asApplication(k, {}, async ({ app: application }, a) => {
      const row = (await listReceivedApplications(a!)).find((r) => r.id === application.id);
      return row?.events.some((e) => e.note === "Private reviewer note") ? "A" : "N";
    }),
  },
  "APP-11": {
    run: (k) => asApplication(k, {}, async ({ app: application, applicant }, a) => {
      await block(a!.id, applicant.id);
      return (await listReceivedApplications(a!)).some((r) => r.id === application.id) ? "A" : "N";
    }),
  },
  "APP-12": {
    custom: {
      APPL: async () => {
        const L = await mkProject();
        const o = await mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id });
        await db.profile.updateMany({ where: { userId: { in: [L.OWN.id, L.EDT.id, L.OD_EDT!.id] } }, data: { messagePermission: "CONNECTIONS" } });
        const applicant = await mkUser();
        await applyToOpportunity(applicant, { opportunityId: o.id, message });
        expect((await canMessage(applicant.id, L.OWN.id)).allowed, "creator").toBe(true);
        expect((await canMessage(applicant.id, L.EDT.id)).allowed, "direct editor").toBe(true);
        expect((await canMessage(applicant.id, L.OD_EDT!.id)).allowed, "delegated org editor").toBe(false);
      },
      MGR: async () => {
        const L = await mkProject();
        const o = await mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id });
        const applicant = await mkUser({ profile: { messagePermission: "CONNECTIONS" } });
        await applyToOpportunity(applicant, { opportunityId: o.id, message });
        expect((await canMessage(L.EDT.id, applicant.id)).allowed).toBe(true);
      },
    },
  },
  "APP-13": {
    custom: {
      MGR: async () => {
        const L = await mkProject();
        const o = await mkOpportunity({ createdById: L.OWN.id, projectId: L.project.id });
        await applyToOpportunity(await mkUser(), { opportunityId: o.id, message });
        const got = async (u: U) => (await db.notification.count({ where: { userId: u.id, type: "APPLICATION_RECEIVED" } })) > 0;
        for (const u of [L.OWN, L.ADM, L.EDT]) expect(await got(u), "direct manager").toBe(true);
        for (const u of [L.OD_OWN!, L.OD_ADM!, L.OD_EDT!]) expect(await got(u), "delegated manager").toBe(true);
        for (const u of [L.MEM, L.O_MEM!]) expect(await got(u), "member").toBe(false);
      },
    },
  },
});

export const oppAppProbes: ProbeTable = { ...opp, ...app };
