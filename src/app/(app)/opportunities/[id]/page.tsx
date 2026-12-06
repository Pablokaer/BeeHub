import type { Metadata } from "next";
import Link from "next/link";
import { positionLabelOf } from "@/lib/positions";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { CalendarClock, Pencil, Users } from "lucide-react";
import { getViewer } from "@/server/auth/viewer";
import { getOpportunity, isOpportunityVisibleToOutsider } from "@/server/opportunities";
import { suggestCandidatesFor } from "@/server/matching";
import { listPublishIdentities } from "@/server/authz";
import { canMessage } from "@/server/messaging";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { setOpportunityStatusAction, withdrawApplicationAction } from "@/app/actions/opportunities";
import { startConversationAction } from "@/app/actions/social";
import { ActionButton } from "@/components/ui/action-button";
import { Avatar } from "@/components/ui/avatar";
import { Badge, KeyValue, Panel, SectionTitle, Skeleton, TagList } from "@/components/ui/misc";
import { ButtonLink } from "@/components/ui/button";
import { RichText } from "@/components/rich-text";
import { MatchBadge, MatchExplainer, reasonTexts } from "@/components/match";
import { ownerOf } from "@/components/opportunity-card";
import { MaybeLink } from "@/components/person-link";
import { ReportButton } from "@/components/report-dialog";
import { ApplyForm } from "./apply-form";
import { entityMetadata, excerpt, NOINDEX } from "@/lib/seo";

// Shared by generateMetadata and the page, so the opportunity loads once per request.
const loadOpportunity = cache(getOpportunity);

export async function generateMetadata({ params }: PageProps<"/opportunities/[id]">): Promise<Metadata> {
  const { id } = await params;
  const [data, { t }] = await Promise.all([loadOpportunity(await getViewer(), id), getI18n()]);
  if (!data) return { title: t.projects.opportunityPage.metaTitle, robots: NOINDEX };
  const { opportunity: o, accepting } = data;
  return entityMetadata({
    title: o.title,
    description: excerpt(o.description),
    path: `/opportunities/${o.id}`,
    // Indexed while an anonymous visitor can see it and it still takes applications: drafts, removed,
    // closed and expired opportunities, and those of private or inactive owners, are not.
    indexable: accepting && (await isOpportunityVisibleToOutsider(null, o)),
    image: "segment",
  });
}

export default async function OpportunityPage({ params }: PageProps<"/opportunities/[id]">) {
  const { id } = await params;
  const viewer = await getViewer();
  const [data, { t, fmt, locale }] = await Promise.all([loadOpportunity(viewer, id), getI18n()]);
  if (!data) notFound();
  const { opportunity: o, canManage, accepting, myApplication, match } = data;
  const op = t.projects.opportunityPage;
  const c = t.projects.common;
  const L = t.projects.labels;
  const owner = ownerOf(o, c.aMember);
  const position = positionLabelOf(o.position, locale);
  const skills = o.tags.filter((t) => t.kind === "SKILL").map((t) => t.tag);
  const topics = o.tags.filter((t) => t.kind === "TOPIC").map((t) => t.tag);
  const orgs = viewer && !canManage ? (await listPublishIdentities(viewer.id)).orgs : [];
  const creatorMessage = viewer && o.createdBy && !canManage && o.createdBy.id !== viewer.id ? (await canMessage(viewer.id, o.createdBy.id)).allowed : false;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
      <article className="flex min-w-0 flex-col gap-4">
        <section className="panel p-5">
          <MaybeLink href={owner.href} className="inline-flex items-center gap-2.5 text-sm font-medium hover:underline">
            {owner.logo}
            {owner.name}
          </MaybeLink>
          <p className="eyebrow mt-4 !normal-case !tracking-normal text-signal">
            {c.lookingFor}
            {position && (
              <>
                {" · "}
                <Link href={`/opportunities?position=${o.position}`} className="font-semibold underline underline-offset-2 hover:text-ink">
                  {position}
                </Link>
              </>
            )}
          </p>
          <h1 className="text-2xl font-semibold leading-tight">{o.title}</h1>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {o.status !== "OPEN" && <Badge tone="warn">{L.opportunityStatus[o.status]}</Badge>}
            <Badge tone="signal">{L.collaboration[o.collaborationType]}</Badge>
            <Badge>{L.opportunityCategory[o.category]}</Badge>
            <Badge>{L.workMode[o.workMode]}{o.location ? ` · ${o.location}` : ""}</Badge>
            {o.isPaid ? <Badge tone="success">{c.paid}</Badge> : <Badge>{c.unpaid}</Badge>}
          </div>
          <p className="mt-3 text-[13px] text-muted">
            {fill(op.published, { time: fmt.timeAgo(o.publishedAt ?? o.createdAt) })}
            {o.deadline && (
              <>
                {" · "}
                <CalendarClock className="inline size-3.5 align-[-2px]" aria-hidden /> {fill(c.applyBy, { date: fmt.date(o.deadline) })}
              </>
            )}
          </p>
        </section>
        <Panel>
          <SectionTitle>{c.description}</SectionTitle>
          <RichText text={o.description} className="text-sm leading-relaxed text-ink-2" />
        </Panel>
        <Panel>
          <SectionTitle>{op.details}</SectionTitle>
          <KeyValue
            items={[
              { label: op.collaboration, value: L.collaboration[o.collaborationType] },
              { label: op.workMode, value: L.workMode[o.workMode] },
              { label: c.location, value: o.location },
              { label: op.experience, value: o.experienceLevel ? L.experience[o.experienceLevel] : c.anyLevel },
              { label: op.duration, value: o.duration ? L.duration[o.duration] : null },
              { label: op.availability, value: o.commitment ? L.commitment[o.commitment] : null },
              { label: op.compensation, value: `${L.compensation[o.compensationType]}${o.compensation ? ` · ${o.compensation}` : ""}` },
            ]}
          />
          {skills.length > 0 && (
            <>
              <h3 className="mb-2 mt-4 text-sm font-semibold">{op.skillsWanted}</h3>
              <TagList tags={skills} max={15} />
            </>
          )}
          {topics.length > 0 && (
            <>
              <h3 className="mb-2 mt-4 text-sm font-semibold">{c.topics}</h3>
              <TagList tags={topics} max={10} />
            </>
          )}
        </Panel>
        {o.project && (
          <Panel>
            <SectionTitle>{fill(op.aboutProject, { name: o.project.name })}</SectionTitle>
            <p className="text-sm text-ink-2">{o.project.summary}</p>
            <Link href={`/p/${o.project.slug}`} className="link mt-2 inline-block text-sm">
              {op.viewProject}
            </Link>
          </Panel>
        )}
        {viewer && !canManage && (
          <div>
            <ReportButton targetType="OPPORTUNITY" targetId={o.id} label={op.report} />
          </div>
        )}
      </article>

      <aside aria-label={canManage ? op.asideManage : op.asideApply} className="flex flex-col gap-4">
        {canManage ? (
          <>
            <Panel>
              <SectionTitle>{c.manage}</SectionTitle>
              <p className="flex items-center gap-1.5 text-sm">
                <Users className="size-4 text-muted" aria-hidden /> {fmt.count(o._count.applications, c.applications)}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ButtonLink href={`/applications/received?opportunity=${o.id}`} size="sm">
                  {op.reviewApplications}
                </ButtonLink>
                <ButtonLink href={`/opportunities/${o.id}/edit`} size="sm" variant="secondary">
                  <Pencil className="size-3.5" aria-hidden /> {c.edit}
                </ButtonLink>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
                {(o.status === "DRAFT" || o.status === "CLOSED" || o.status === "FILLED") && (
                  <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "OPEN" }} variant="primary">
                    {o.status === "DRAFT" ? c.publish : c.reopen}
                  </ActionButton>
                )}
                {o.status === "OPEN" && (
                  <>
                    <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "CLOSED" }}>
                      {op.closeApplications}
                    </ActionButton>
                    <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "FILLED" }}>
                      {op.markFilled}
                    </ActionButton>
                  </>
                )}
                {o.status !== "ARCHIVED" && (
                  <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "ARCHIVED" }} variant="ghost" confirm={op.archiveConfirm}>
                    {op.archive}
                  </ActionButton>
                )}
                {o.status === "ARCHIVED" && (
                  <ActionButton action={setOpportunityStatusAction} fields={{ opportunityId: o.id, status: "CLOSED" }}>
                    {op.unarchive}
                  </ActionButton>
                )}
              </div>
            </Panel>
            {viewer && (
              <Suspense fallback={<Skeleton className="h-40 w-full" />}>
                <Candidates viewerId={viewer.id} opportunityId={o.id} />
              </Suspense>
            )}
          </>
        ) : (
          <Panel>
            {!viewer ? (
              <>
                <SectionTitle>{op.interested}</SectionTitle>
                <p className="text-sm text-muted">{op.signInBody}</p>
                <ButtonLink href={`/login?next=/opportunities/${o.id}`} className="mt-3 w-full">
                  {op.signIn}
                </ButtonLink>
              </>
            ) : myApplication && myApplication.status !== "WITHDRAWN" ? (
              <>
                <SectionTitle>{op.yourApplication}</SectionTitle>
                <p className="text-sm">
                  {op.status} <Badge tone={myApplication.status === "ACCEPTED" ? "success" : myApplication.status === "REJECTED" ? "danger" : "accent"}>{L.applicationStatus[myApplication.status]}</Badge>
                </p>
                <p className="mt-1 text-xs text-muted">{fill(op.sent, { time: fmt.timeAgo(myApplication.createdAt) })}</p>
                <div className="mt-3 flex gap-2">
                  <ButtonLink href="/applications" size="sm" variant="secondary">
                    {op.track}
                  </ButtonLink>
                  {["RECEIVED", "IN_REVIEW", "CONTACTED"].includes(myApplication.status) && (
                    <ActionButton action={withdrawApplicationAction} fields={{ applicationId: myApplication.id }} variant="ghost" confirm={c.withdrawConfirm} swapFocus={`application:${o.id}`}>
                      {c.withdraw}
                    </ActionButton>
                  )}
                </div>
              </>
            ) : !accepting ? (
              <>
                <SectionTitle>{op.closedTitle}</SectionTitle>
                <p className="text-sm text-muted">{op.closedBody}</p>
              </>
            ) : !viewer.emailVerified ? (
              <>
                <SectionTitle>{op.apply}</SectionTitle>
                <p className="text-sm text-muted">{op.confirmEmail}</p>
              </>
            ) : (
              <>
                <SectionTitle>{op.apply}</SectionTitle>
                <ApplyForm opportunityId={o.id} orgs={orgs.map((x) => ({ id: x.id, name: x.name }))} t={t.projects.applyForm} />
              </>
            )}
            {creatorMessage && o.createdBy && (
              <div className="mt-4 border-t border-line pt-3">
                <ActionButton action={startConversationAction} fields={{ userId: o.createdBy.id }}>
                  {fill(c.messageName, { name: o.createdBy.profile?.displayName ?? "" })}
                </ActionButton>
              </div>
            )}
          </Panel>
        )}
        {match && <MatchExplainer match={match} />}
      </aside>
    </div>
  );
}

async function Candidates({ viewerId, opportunityId }: { viewerId: string; opportunityId: string }) {
  const [people, { t }] = await Promise.all([suggestCandidatesFor(viewerId, opportunityId, 6), getI18n()]);
  const op = t.projects.opportunityPage;
  const whys = await Promise.all(people.map(async ({ match }) => (await reasonTexts(match.reasons.filter((r) => r.positive).slice(0, 2))).join(" · ")));
  return (
    <Panel>
      <SectionTitle>{op.suggested}</SectionTitle>
      {people.length === 0 ? (
        <p className="text-[13px] text-muted">{op.suggestedEmpty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {people.map(({ user, match }, i) => {
            const name = user.profile?.displayName ?? user.username;
            return (
              <li key={user.id} className="flex items-start gap-2.5">
                <Avatar seed={user.username} imageKey={user.profile?.avatarKey} art={user.profile?.avatarArt} size="sm" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <Link href={`/u/${user.username}`} className="truncate text-sm font-medium hover:underline">
                      {name}
                    </Link>
                    <MatchBadge score={match.score} />
                  </div>
                  <p className="text-xs text-muted">{whys[i]}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
