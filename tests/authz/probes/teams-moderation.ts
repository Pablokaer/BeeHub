/** §14 Partnership (PSH), §15 Invitation (INV), §16 Moderation (MOD), §17 Media (MED), §18 Audit log (AUD), §19 Other endpoints (EP). */
import { expect } from "vitest";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { db } from "@/server/db";
import { env, originOf } from "@/server/env";
import { cancelPartnershipRequest, endPartnership, requestPartnership, respondToPartnership, type EntityRef } from "@/server/partnerships";
import { cancelInvitation, inviteToOrganization, listMyInvitations, respondToInvitation } from "@/server/invitations";
import { getOrganizationForManage, getOrganizationPage, removeOrgMember, updateOrgMemberRole } from "@/server/organizations";
import { fileReport, listAuditLog, resolveReport, setUserSuspended } from "@/server/moderation";
import { getPost } from "@/server/posts";
import { getProjectPage } from "@/server/projects";
import { getOpportunity } from "@/server/opportunities";
import { updateProfile } from "@/server/profiles";
import { storeImage } from "@/server/uploads";
import { canReadMedia } from "@/server/media-access";
import { recoverAccount } from "@/server/auth/recovery";
import { setSupportRequestHandled, submitSupportRequest } from "@/server/support";
import { recoverAccountAction } from "@/app/actions/recovery";
import { setSupportRequestHandledAction, submitSupportRequestAction } from "@/app/actions/support";
import SupportRequestsPage from "@/app/(app)/moderation/support/page";
import AccountRecoveryPage from "@/app/(app)/moderation/recovery/page";
import {
  cancelInvitationAction, cancelPartnershipAction, endPartnershipAction, inviteToOrgAction, requestPartnershipAction, respondInvitationAction, respondPartnershipAction,
} from "@/app/actions/teams";
import { reportAction, resolveReportAction, suspendUserAction } from "@/app/actions/social";
import { updateProfileAction } from "@/app/actions/settings";
import InvitationsPage from "@/app/(app)/network/invitations/page";
import ModerationPage from "@/app/(app)/moderation/page";
import ManageOrgPage from "@/app/(app)/orgs/[slug]/manage/page";
import DevMailboxPage from "@/app/(app)/dev/mailbox/page";
import { POST as uploadRoute } from "@/app/api/uploads/route";
import { GET as tagsRoute } from "@/app/api/tags/route";
import { GET as healthRoute } from "@/app/api/health/route";
import { GET as healthLiveRoute } from "@/app/api/health/live/route";
import { GET as healthReadyRoute } from "@/app/api/health/ready/route";
import { POST as cronRoute } from "@/app/api/cron/notification-emails/route";
import { POST as clientErrorsRoute } from "@/app/api/client-errors/route";
import { POST as cspReportRoute } from "@/app/api/csp-report/route";
import sitemap from "@/app/sitemap";
import { getPublicOpportunityCard, getPublicProjectCard } from "@/server/seo";
import { POST as emailEventsRoute } from "@/app/api/webhooks/email-events/route";
import { POST as emailProviderRoute } from "@/app/api/webhooks/email-events/[provider]/route";
import { POST as unsubscribeRoute } from "@/app/api/email/unsubscribe/route";
import { createUnsubscribeToken } from "@/server/mail/unsubscribe-token";
import { act, pageOutcome, pageProps, signIn, view, type Outcome } from "../harness";
import { block, mkOpportunity, mkOrg, mkPost, mkProject, mkUser, uniq, who, type OrgLadder, type U } from "../world";
import { same, type ProbeTable } from "./types";
import { jar } from "../session-jar";

// ───────────── §14 Partnership ─────────────

/** Side A (requester) and side B (target) are organizations. Keys: MBR, A-ADM, A-EDT, B-ADM, B-EDT. */
async function asPartners(k: string, fn: (A: OrgLadder, B: OrgLadder, a: U) => Promise<Outcome>, setupB?: (B: OrgLadder) => Promise<unknown>) {
  const [A, B] = await Promise.all([mkOrg(), mkOrg()]);
  await setupB?.(B);
  const actor = { "A-ADM": A.ADM, "A-EDT": A.EDT, "B-ADM": B.ADM, "B-EDT": B.EDT }[k] ?? (await mkUser());
  return fn(A, B, actor);
}

const ref = (L: OrgLadder): EntityRef => ({ organizationId: L.org.id });

const partnerships: ProbeTable = {
  "PSH-01": { gate: { action: requestPartnershipAction }, run: (k) => asPartners(k, (A, B, a) => act(() => requestPartnership(a, ref(A), ref(B)))) },
  "PSH-02": {
    gate: { action: requestPartnershipAction },
    run: async (k) => same([
      await asPartners(k, async (A, _B, a) => {
        const p = await db.project.create({ data: { slug: uniq("privtarget"), name: "Private target", summary: "Private", visibility: "PRIVATE" } });
        return act(() => requestPartnership(a, ref(A), { projectId: p.id }));
      }),
      await asPartners(k, (A, B, a) => act(() => requestPartnership(a, ref(A), ref(B))), (B) => db.organization.update({ where: { id: B.org.id }, data: { status: "ARCHIVED" } })),
      await asPartners(k, (A, B, a) => act(() => requestPartnership(a, ref(A), ref(B))), (B) => db.organization.update({ where: { id: B.org.id }, data: { status: "REMOVED" } })),
    ]),
  },
  "PSH-03": {
    gate: { action: requestPartnershipAction },
    // Side A is a PRIVATE project; its ADMIN (direct) or EDITOR asks a public org.
    run: async (k) => {
      const [L, B] = await Promise.all([mkProject({ visibility: "PRIVATE" }), mkOrg()]);
      const a = k === "A-ADM" ? L.ADM : k === "A-EDT" ? L.EDT : await mkUser();
      const outcome = await act(() => requestPartnership(a, { projectId: L.project.id }, ref(B)));
      const leaked = await db.notification.count({ where: { userId: B.OWN.id, type: "PARTNERSHIP_REQUEST", text: { contains: L.project.name } } });
      expect(leaked, "private project name sent to the target's admins").toBe(0);
      return outcome;
    },
  },
  "PSH-04": {
    run: (k) => asPartners(k, async (A, B, a) => {
      await requestPartnership(A.OWN, ref(A), ref(B));
      return act(() => requestPartnership(a, ref(B), ref(A)));
    }),
  },
  "PSH-05": {
    gate: { action: respondPartnershipAction },
    run: async (k) => same(await Promise.all([true, false].map((accept) => asPartners(k, async (A, B, a) => {
      const r = await requestPartnership(A.OWN, ref(A), ref(B));
      return act(() => respondToPartnership(a, r.id, accept));
    })))),
  },
  "PSH-06": {
    gate: { action: cancelPartnershipAction },
    run: (k) => asPartners(k, async (A, B, a) => {
      const r = await requestPartnership(A.OWN, ref(A), ref(B));
      return act(() => cancelPartnershipRequest(a, r.id));
    }),
  },
  "PSH-07": {
    gate: { action: endPartnershipAction },
    run: (k) => asPartners(k, async (A, B, a) => {
      const r = await requestPartnership(A.OWN, ref(A), ref(B));
      await respondToPartnership(B.OWN, r.id, true);
      return act(() => endPartnership(a, r.id));
    }),
  },
  "PSH-08": {
    run: (k) => asPartners(k, async (A, B, a) => {
      const r = await requestPartnership(A.OWN, ref(A), ref(B));
      await respondToPartnership(B.OWN, r.id, false);
      return act(() => requestPartnership(a, ref(A), ref(B)));
    }),
  },
  "PSH-09": {
    // The org page lists a public partner but hides one that is now a PRIVATE project.
    run: async (k) => {
      const [B, publicPartner, privatePartner] = await Promise.all([mkOrg(), mkProject(), mkProject()]);
      for (const p of [publicPartner, privatePartner]) {
        const r = await requestPartnership(p.OWN, { projectId: p.project.id }, ref(B));
        await respondToPartnership(B.OWN, r.id, true);
      }
      await db.project.update({ where: { id: privatePartner.project.id }, data: { visibility: "PRIVATE" } });
      const viewer = { "A-ADM": publicPartner.ADM, "A-EDT": publicPartner.EDT, "B-ADM": B.ADM, "B-EDT": B.EDT, ANON: null }[k] ?? (await mkUser());
      const ids = ((await getOrganizationPage(viewer as never, B.org.slug))?.partners ?? []).map((p) => p.other.id);
      return ids.includes(publicPartner.project.id) && !ids.includes(privatePartner.project.id) ? "A" : "N";
    },
  },
};

// ───────────── §15 Invitation ─────────────

const INVITER_DEMOTED = "Inviter after demotion/removal";
const CURRENT_ADMIN = "Current entity ADMIN+";

/** A pending org invitation sent by the org ADMIN. Keys are the INV column headers. */
async function asInvitation(k: string, fn: (L: OrgLadder, inv: { id: string }, a: U) => Promise<Outcome>, o: { status?: "ARCHIVED" | "REMOVED" } = {}) {
  const L = await mkOrg();
  const invitee = await mkUser();
  const inv = await inviteToOrganization(L.ADM, L.org.id, { username: invitee.username, role: "EDITOR" });
  if (o.status) await db.organization.update({ where: { id: L.org.id }, data: { status: o.status } });
  let a: U;
  if (k === "Invitee") a = invitee;
  else if (k === CURRENT_ADMIN) a = L.OWN;
  else if (k === INVITER_DEMOTED) {
    await db.organizationMember.update({ where: { organizationId_userId: { organizationId: L.org.id, userId: L.ADM.id } }, data: { role: "MEMBER" } });
    a = L.ADM;
  } else a = await mkUser();
  return fn(L, inv, a);
}

const invitations: ProbeTable = {
  "INV-01": {
    gate: { action: inviteToOrgAction },
    run: (k) => asInvitation(k, async (L, _inv, a) => {
      const outcome = await act(async () => inviteToOrganization(a, L.org.id, { username: (await mkUser()).username, role: "MEMBER" }));
      if (k === CURRENT_ADMIN) {
        // The invitee must be active, not blocked with the inviter and not already a member.
        const [inactive, blocked] = await Promise.all([mkUser({ status: "SUSPENDED" }), mkUser()]);
        await block(blocked.id, a.id);
        for (const username of [inactive.username, blocked.username, L.MEM.username]) {
          expect(await act(() => inviteToOrganization(a, L.org.id, { username, role: "MEMBER" })), username).toBe("D");
        }
      }
      return outcome;
    }),
  },
  "INV-02": {
    gate: { action: respondInvitationAction },
    run: async (k) => same(await Promise.all([true, false].map((accept) => asInvitation(k, (_L, inv, a) => act(() => respondToInvitation(a, inv.id, accept)))))),
  },
  "INV-03": {
    gate: { action: respondInvitationAction },
    run: async (k) => same(await Promise.all((["ARCHIVED", "REMOVED"] as const).map((status) => asInvitation(k, (_L, inv, a) => act(() => respondToInvitation(a, inv.id, true)), { status })))),
  },
  "INV-04": {
    gate: { action: respondInvitationAction },
    run: (k) => asInvitation(k, async (L, inv, a) => {
      // The inviting ADMIN is demoted before the invitee accepts.
      await db.organizationMember.update({ where: { organizationId_userId: { organizationId: L.org.id, userId: L.ADM.id } }, data: { role: "MEMBER" } });
      const outcome = await act(() => respondToInvitation(a, inv.id, true));
      // Refused and voided (F-02, #52): no membership is granted and the invitation can't be retried.
      expect(await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: L.org.id, userId: a.id } } })).toBeNull();
      expect((await db.invitation.findUnique({ where: { id: inv.id } }))?.status).toBe("CANCELED");
      return outcome;
    }),
  },
  "INV-05": { gate: { action: cancelInvitationAction }, run: (k) => asInvitation(k, (_L, inv, a) => act(() => cancelInvitation(a, inv.id))) },
  "INV-06": {
    gate: { page: () => InvitationsPage() },
    run: (k) => asInvitation(k, async (_L, inv, a) => ((await listMyInvitations(a)).some((i) => i.id === inv.id) ? "A" : "N")),
  },
  "INV-07": {
    gate: { page: () => ManageOrgPage(pageProps({ slug: "any-org" })) },
    subjects: { [CURRENT_ADMIN]: [CURRENT_ADMIN, "EDITOR"] },
    run: (k) => asInvitation(k === "EDITOR" ? "Other MBR" : k, async (L, inv, a) => {
      const viewer = k === "EDITOR" ? L.EDT : a;
      return act(async () => {
        const { org } = await getOrganizationForManage(viewer, L.org.slug);
        if (!org.invitations.some((i) => i.id === inv.id)) throw new Error("pending invitation not listed");
      });
    }),
  },
  "INV-08": {
    gate: { action: respondInvitationAction },
    run: (k) => asInvitation(k, async (L, inv, a) => {
      await db.invitation.update({ where: { id: inv.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const outcome = await act(() => respondToInvitation(a, inv.id, true));
      if (k === "Invitee") {
        // Refused without granting anything; the invitee can still decline it to clear it.
        expect(await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: L.org.id, userId: a.id } } })).toBeNull();
        expect(await act(() => respondToInvitation(a, inv.id, false))).toBe("A");
      }
      return outcome;
    }),
  },
  "INV-09": {
    gate: { action: respondInvitationAction },
    run: async () => {
      // The inviting ADMIN is demoted (one org) or removed (another) by the owner through the service.
      const outcomes = await Promise.all(
        [
          (L: OrgLadder) => updateOrgMemberRole(L.OWN, L.org.id, L.ADM.id, "MEMBER"),
          (L: OrgLadder) => removeOrgMember(L.OWN, L.org.id, L.ADM.id),
        ].map(async (change) => {
          const L = await mkOrg();
          const invitee = await mkUser();
          const inv = await inviteToOrganization(L.ADM, L.org.id, { username: invitee.username, role: "EDITOR" });
          await change(L);
          expect((await db.invitation.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("CANCELED");
          const outcome = await act(() => respondToInvitation(invitee, inv.id, true));
          expect(await db.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: L.org.id, userId: invitee.id } } })).toBeNull();
          return outcome;
        }),
      );
      return same(outcomes);
    },
  },
};

// ───────────── §16 Moderation, §18 Audit log ─────────────

const staffOrMember = (k: string) => who({}, k === "ADM" ? "ADMIN" : k);

/** Files a report as a fresh member, or as a moderator for items members can't see (SEC-19). */
async function openReport(targetType: "POST" | "USER" | "PROJECT", targetId: string, asStaff = false) {
  const reporter = await mkUser(asStaff ? { role: "MODERATOR" } : {});
  return fileReport(reporter, { targetType, targetId, reason: "SPAM" });
}

const moderation: ProbeTable = {
  "MOD-01": {
    gate: { action: reportAction },
    run: async (k) => {
      const a = await staffOrMember(k);
      const p = await mkPost({ authorId: (await mkUser()).id });
      return act(() => fileReport(a, { targetType: "POST", targetId: p.id, reason: "SPAM" }));
    },
  },
  "MOD-02": {
    gate: { action: reportAction },
    // Reporting the id of a private project the reporter can't see looks like a missing id (F-23, fixed).
    run: async (k) => {
      const a = await staffOrMember(k);
      const L = await mkProject({ visibility: "PRIVATE" });
      return act(() => fileReport(a, { targetType: "PROJECT", targetId: L.project.id, reason: "SPAM" }));
    },
  },
  "MOD-03": {
    gate: { page: () => ModerationPage(pageProps()) },
    run: async (k) => pageOutcome(await staffOrMember(k), () => ModerationPage(pageProps())),
  },
  "MOD-04": {
    gate: { action: resolveReportAction },
    run: async (k) => {
      const a = await staffOrMember(k);
      const p = await mkPost({ authorId: (await mkUser()).id });
      const r = await openReport("POST", p.id);
      return act(() => resolveReport(a, r.id, "remove_content"));
    },
  },
  "MOD-05": {
    // "suspend_user" on a POST report is refused and changes nothing; "restore" never
    // reactivates an owner-archived project (MOD-01).
    run: async (k) => {
      const a = await staffOrMember(k);
      const author = await mkUser();
      const p = await mkPost({ authorId: author.id });
      const postReport = await openReport("POST", p.id);
      const wrongType = await act(() => resolveReport(a, postReport.id, "suspend_user"));
      const postLive = (await db.post.findUniqueOrThrow({ where: { id: p.id } })).status === "PUBLISHED";
      const authorActive = (await db.user.findUniqueOrThrow({ where: { id: author.id } })).status === "ACTIVE";
      const L = await mkProject({ status: "ARCHIVED" });
      const r = await openReport("PROJECT", L.project.id, true);
      await db.report.update({ where: { id: r.id }, data: { status: "ACTIONED" } });
      const archivedRestore = await act(() => resolveReport(a, r.id, "restore"));
      const stillArchived = (await db.project.findUniqueOrThrow({ where: { id: L.project.id } })).status === "ARCHIVED";
      return wrongType === "D" && archivedRestore === "D" && postLive && authorActive && stillArchived ? "A" : "N";
    },
  },
  ...Object.fromEntries(([["MOD-06", "USER"], ["MOD-07", "MODERATOR"], ["MOD-08", "ADMIN"]] as const).map(([id, role]) => [id, {
    gate: { action: suspendUserAction },
    run: async (k: string) => {
      const a = await staffOrMember(k);
      const t = await mkUser({ role });
      return same([await act(() => setUserSuspended(a, t.id, true)), await act(() => setUserSuspended(a, t.id, false))]);
    },
  }])),
  "MOD-09": {
    run: async (k) => {
      const [a, admin] = await Promise.all([staffOrMember(k), who({}, "ADMIN")]);
      const t = await mkUser();
      await setUserSuspended(admin, t.id, true);
      return act(() => setUserSuspended(a, t.id, false));
    },
  },
  "MOD-10": {
    run: async (k) => {
      const a = await staffOrMember(k);
      const t = await mkUser({ status: "DEACTIVATED" });
      const outcome = await act(() => setUserSuspended(a, t.id, false));
      return (await db.user.findUniqueOrThrow({ where: { id: t.id } })).status === "ACTIVE" ? "A" : outcome;
    },
  },
  "MOD-11": { gate: { page: () => ModerationPage(pageProps()) }, run: async (k) => act(async () => listAuditLog(await staffOrMember(k))) },
  "MOD-12": {
    run: async (k) => {
      const a = await staffOrMember(k);
      const L = await mkProject({ visibility: "PRIVATE" });
      const removed = await mkPost({ authorId: L.OWN.id, status: "REMOVED" });
      const draft = await mkOpportunity({ createdById: L.OWN.id, status: "DRAFT" });
      return same([
        await view(() => getPost(a as never, removed.id)),
        await view(() => getProjectPage(a as never, L.project.slug)),
        await view(() => getOpportunity(a as never, draft.id)),
      ]);
    },
  },
  "AUD-01": { gate: { page: () => ModerationPage(pageProps({}, { tab: "audit" })) }, run: async (k) => act(async () => listAuditLog(await staffOrMember(k))) },
  // LAUNCH-10: the contact form inbox and staff-assisted account recovery.
  "MOD-16": {
    gate: { page: () => SupportRequestsPage(pageProps()) },
    run: async (k) => pageOutcome(await staffOrMember(k), () => SupportRequestsPage(pageProps())),
  },
  "MOD-17": {
    gate: { action: setSupportRequestHandledAction },
    run: async (k) => {
      const a = await staffOrMember(k);
      const { id } = await submitSupportRequest(supportInput(), {});
      return same([await act(() => setSupportRequestHandled(a, id, true)), await act(() => setSupportRequestHandled(a, id, false))]);
    },
  },
  "MOD-18": {
    gate: { page: () => AccountRecoveryPage(pageProps()) },
    run: async (k) => {
      const target = await mkUser();
      return pageOutcome(await staffOrMember(k), () => AccountRecoveryPage(pageProps({}, { q: target.username })));
    },
  },
  "MOD-19": {
    gate: { action: recoverAccountAction },
    run: async (k) => {
      const a = await staffOrMember(k);
      const [lostDevice, lostInbox] = await Promise.all([mkUser(), mkUser()]);
      await db.twoFactor.create({ data: { userId: lostDevice.id, secret: "authz-fixture", enabledAt: new Date() } });
      return same([
        await act(() => recoverAccount(a, { userId: lostDevice.id, reason: RECOVERY_REASON, resetTwoFactor: true })),
        await act(() => recoverAccount(a, { userId: lostInbox.id, reason: RECOVERY_REASON, resetTwoFactor: false, newEmail: `${uniq("moved")}@authz.test` })),
      ]);
    },
  },
  "MOD-20": {
    run: async (k) => {
      const a = await staffOrMember(k);
      return act(() => recoverAccount(a, { userId: a.id, reason: RECOVERY_REASON, resetTwoFactor: true }));
    },
  },
};

const RECOVERY_REASON = "Authz matrix probe: identity verified out of band (fixture).";

function supportInput() {
  return { category: "SUPPORT" as const, name: "Visitor", email: `${uniq("visitor")}@authz.test`, subject: "A question", message: "How do I join a project as a volunteer?" };
}

// ───────────── §17 Media ─────────────

async function png() {
  const data = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#3366ff" } }).png().toBuffer();
  return new File([new Uint8Array(data)], "pixel.png", { type: "image/png" });
}

const uploadRequest = async () => {
  const form = new FormData();
  form.set("purpose", "post");
  form.set("file", await png());
  // assertSameOrigin accepts only the APP_URL origin (SEC-15).
  const origin = new URL(env().APP_URL).origin;
  return uploadRoute(new NextRequest(`${origin}/api/uploads`, { method: "POST", body: form, headers: { origin, host: new URL(origin).host } }));
};

const media: ProbeTable = {
  "MED-01": { gate: { route: uploadRequest }, run: async () => act(async () => storeImage(await mkUser(), await png(), "post")) },
  "MED-02": {
    run: async (k) => {
      const [owner, other] = await Promise.all([mkUser(), mkUser()]);
      const { key } = await storeImage(owner, await png(), "avatar");
      const a = k === "Uploader" ? owner : other;
      const base = { displayName: "Name", languages: [], links: [], availability: [], preferredWorkModes: [], preferredCollabs: [], skills: [], interests: [] };
      return act(() => updateProfile(a, { ...base, avatarKey: key }));
    },
    gate: { action: updateProfileAction },
  },
  "MED-03": {
    // An image in a PRIVATE project's gallery, uploaded by a team member.
    run: async (k) => {
      const L = await mkProject({ visibility: "PRIVATE" });
      const key = `2026/${uniq("gallerykey")}cccccccccccccccccccc.webp`;
      await db.mediaAsset.create({ data: { key, ownerId: L.EDT.id, mimeType: "image/webp", sizeBytes: 1 } });
      await db.projectImage.create({ data: { projectId: L.project.id, key, position: 0 } });
      const viewer = k === "Uploader" ? L.EDT : k === "ANON" ? null : await mkUser();
      return (await canReadMedia(viewer, key)) ? "A" : "N";
    },
  },
};

// ───────────── §19 Other endpoints ─────────────

async function routeAs(k: string, call: () => Promise<Response>) {
  await signIn(k === "ANON" ? null : await mkUser());
  try {
    return await call();
  } finally {
    jar.clear();
  }
}

const cronCall = (auth?: string) =>
  cronRoute(new NextRequest("http://localhost/api/cron/notification-emails", { method: "POST", headers: auth ? { authorization: auth } : {} }));

async function checkCron(k: string) {
  const secret = env().CRON_SECRET;
  expect((await routeAs(k, () => cronCall())).status, "no secret given").toBe(403);
  expect((await routeAs(k, () => cronCall("Bearer wrong-secret"))).status, "wrong secret").toBe(403);
  if (secret) expect((await routeAs(k, () => cronCall(`Bearer ${secret}`))).status, "right secret").toBe(200);
  else expect((await routeAs(k, () => cronCall("Bearer "))).status, "secret unset").toBe(403);
}

const clientErrorCall = (origin: string) =>
  clientErrorsRoute(
    new NextRequest("http://localhost/api/client-errors", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ kind: "error", name: "Error", message: "authz probe" }),
    }),
  );

async function checkClientErrors(k: string) {
  expect((await routeAs(k, () => clientErrorCall(originOf(env().APP_URL)!))).status, "same-origin report").toBe(204);
  expect((await routeAs(k, () => clientErrorCall("https://evil.example"))).status, "cross-origin report").toBe(403);
}

/** Bounce/complaint webhooks: a session is no credential, and missing or forged credentials suppress nothing. */
async function checkEmailWebhooks(k: string) {
  const target = `${uniq("victim")}@x.test`;
  const generic = (auth?: string) =>
    emailEventsRoute(new NextRequest("http://localhost/api/webhooks/email-events", {
      method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ events: [{ type: "complaint", email: target }] }),
    }));
  const native = (provider: string, body: unknown, headers: Record<string, string> = {}) =>
    emailProviderRoute(
      new NextRequest(`http://localhost/api/webhooks/email-events/${provider}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ provider }) },
    );
  const postmark = { RecordType: "SpamComplaint", Type: "SpamComplaint", Email: target };
  const resend = { type: "email.complained", data: { to: [target] } };
  const ts = String(Math.floor(Date.now() / 1000));
  const denied = [
    await routeAs(k, () => generic()),
    await routeAs(k, () => generic("Bearer wrong-secret")),
    await routeAs(k, () => native("postmark", postmark)),
    await routeAs(k, () => native("postmark", postmark, { authorization: `Basic ${Buffer.from("beehub:wrong-secret").toString("base64")}` })),
    await routeAs(k, () => native("resend", resend)),
    await routeAs(k, () => native("resend", resend, { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": `v1,${Buffer.alloc(32).toString("base64")}` })),
  ];
  for (const res of denied) expect([401, 403], "no valid credential").toContain(res.status);
  expect((await routeAs(k, () => native("unknown", postmark))).status, "unknown provider").toBe(404);
  expect(await db.emailSuppression.count({ where: { address: target } })).toBe(0);
}

const unsubscribeCall = (token?: string) =>
  unsubscribeRoute(new NextRequest(`http://localhost/api/email/unsubscribe${token ? `?token=${encodeURIComponent(token)}` : ""}`, { method: "POST", body: "List-Unsubscribe=One-Click" }));

/** EP-10: the signed token is the only authorization, for its own user and scope; the caller's session changes nothing. */
async function checkUnsubscribe(k: string) {
  const owner = await mkUser();
  const other = await mkUser();
  for (const u of [owner, other]) {
    await db.notificationPreference.create({ data: { userId: u.id, type: "NEW_MESSAGE", email: true } });
  }
  const emailOn = async (userId: string) => (await db.notificationPreference.findUniqueOrThrow({ where: { userId_type: { userId, type: "NEW_MESSAGE" } } })).email;
  const token = createUnsubscribeToken(owner.id, "ALL");
  expect((await routeAs(k, () => unsubscribeCall())).status, "no token").toBe(400);
  expect((await routeAs(k, () => unsubscribeCall(token.replace(owner.id, other.id)))).status, "token re-pointed at another user").toBe(400);
  expect(await emailOn(other.id), "the other user is untouched").toBe(true);
  expect((await routeAs(k, () => unsubscribeCall(token))).status, "valid token").toBe(200);
  expect(await emailOn(owner.id), "the token's user is unsubscribed").toBe(false);
  expect(await emailOn(other.id), "only the token's user").toBe(true);
}

const endpoints: ProbeTable = {
  "EP-01": { run: async (k) => ((await routeAs(k, () => tagsRoute(new NextRequest("http://localhost/api/tags?q=re")))).status === 200 ? "A" : "D") },
  "EP-02": {
    run: async (k) => {
      for (const route of [healthRoute, healthLiveRoute, healthReadyRoute]) {
        if ((await routeAs(k, () => route())).status !== 200) return "D";
      }
      return "A";
    },
  },
  "EP-03": { custom: { ANON: () => checkCron("ANON"), MBR: () => checkCron("MBR") } },
  "EP-04": { run: async (k) => pageOutcome(k === "ANON" ? null : await who({}, k), () => DevMailboxPage()) },
  "EP-05": { custom: { ANON: () => checkClientErrors("ANON"), MBR: () => checkClientErrors("MBR") } },
  // Public by design, and the same for everyone: "A" when the public project is listed and the private one
  // is not, even for the private project's own owner.
  "EP-06": {
    run: async (k) => {
      const pub = await mkProject();
      const priv = await mkProject({ visibility: "PRIVATE" });
      await signIn(k === "ANON" ? null : priv.OWN);
      try {
        const urls = (await sitemap()).map((e) => e.url);
        const has = (slug: string) => urls.some((u) => u.endsWith(`/p/${slug}`));
        return has(pub.project.slug) && !has(priv.project.slug) ? "A" : "D";
      } finally {
        jar.clear();
      }
    },
  },
  "EP-07": {
    run: async (k) => {
      const pub = await mkProject();
      const priv = await mkProject({ visibility: "PRIVATE" });
      const open = await mkOpportunity({ createdById: pub.OWN.id, projectId: pub.project.id });
      const hidden = await mkOpportunity({ createdById: priv.OWN.id, projectId: priv.project.id });
      await signIn(k === "ANON" ? null : priv.OWN);
      try {
        const shown = !!(await getPublicProjectCard(pub.project.slug)) && !!(await getPublicOpportunityCard(open.id));
        const leaked = !!(await getPublicProjectCard(priv.project.slug)) || !!(await getPublicOpportunityCard(hidden.id));
        return shown && !leaked ? "A" : "D";
      } finally {
        jar.clear();
      }
    },
  },
  "EP-08": {
    run: async (k) => {
      await db.rateLimit.deleteMany({ where: { key: { startsWith: "cspReport" } } });
      const req = new NextRequest("http://localhost/api/csp-report", {
        method: "POST",
        headers: { "content-type": "application/csp-report" },
        body: JSON.stringify({ "csp-report": { "document-uri": "http://localhost/feed", "blocked-uri": "inline", "violated-directive": "script-src" } }),
      });
      return (await routeAs(k, () => cspReportRoute(req))).status === 204 ? "A" : "D";
    },
  },
  "EP-09": { custom: { ANON: () => checkEmailWebhooks("ANON"), MBR: () => checkEmailWebhooks("MBR") } },
  "EP-10": { custom: { ANON: () => checkUnsubscribe("ANON"), MBR: () => checkUnsubscribe("MBR") } },
  "EP-11": {
    // The public contact form: signed out or in, through the server action itself.
    run: async (k) => {
      await signIn(k === "ANON" ? null : await mkUser());
      try {
        const fd = new FormData();
        for (const [key, value] of Object.entries(supportInput())) fd.set(key, value);
        const r = await submitSupportRequestAction(null, fd);
        return r?.ok ? "A" : "D";
      } finally {
        jar.clear();
      }
    },
  },
};

export const teamsModerationProbes: ProbeTable = { ...partnerships, ...invitations, ...moderation, ...media, ...endpoints };
