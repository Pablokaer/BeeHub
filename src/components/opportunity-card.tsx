import Link from "next/link";
import { CalendarClock, MapPin, Users } from "lucide-react";
import type { OpportunityCardData } from "@/server/selects";
import type { MatchResult } from "@/lib/matching-engine";
import { getI18n } from "@/server/i18n";
import { fill } from "@/lib/i18n/text";
import { Avatar, EntityLogo } from "./ui/avatar";
import { Badge, TagList } from "./ui/misc";
import { MatchBadge } from "./match";
import { positionLabelOf } from "@/lib/positions";
import { matchReasonText } from "@/lib/matching-engine";
import { personHref, personName } from "@/lib/people";
import { MaybeLink } from "./person-link";

type Opp = Pick<OpportunityCardData, "id" | "title" | "collaborationType" | "workMode" | "location" | "isPaid" | "status" | "publishedAt" | "createdAt" | "project" | "organization" | "createdBy"> &
  Partial<Pick<OpportunityCardData, "tags" | "experienceLevel" | "deadline" | "_count" | "compensation" | "position">>;

type EntityRef = { name: string; slug: string; logoKey: string | null } | null;
type OwnerRef = {
  project: EntityRef;
  organization: EntityRef;
  createdBy: { username: string; profile: { displayName: string; avatarKey: string | null; avatarArt?: string | null } | null } | null;
};

/** Who published an opportunity; `memberName` names a personal one whose author is gone ("A member"). */
export function ownerOf(o: OwnerRef, memberName = "A member") {
  if (o.project) return { name: o.project.name, href: `/p/${o.project.slug}`, logo: <EntityLogo name={o.project.name} imageKey={o.project.logoKey} kind="project" size="md" /> };
  if (o.organization) return { name: o.organization.name, href: `/o/${o.organization.slug}`, logo: <EntityLogo name={o.organization.name} imageKey={o.organization.logoKey} kind="org" size="md" /> };
  const name = o.createdBy ? personName(o.createdBy) : memberName;
  return { name, href: o.createdBy ? personHref(o.createdBy) : null, logo: <Avatar seed={o.createdBy?.username ?? "member"} imageKey={o.createdBy?.profile?.avatarKey} art={o.createdBy?.profile?.avatarArt} size="md" /> };
}

/** Compact one-line row used in sidebars and the landing page. */
export async function OpportunityRow({ opportunity: o }: { opportunity: Opp }) {
  const { t } = await getI18n();
  const { labels, common } = t.projects;
  const owner = ownerOf(o, common.aMember);
  return (
    <Link href={`/opportunities/${o.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-sunken">
      {owner.logo}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink">{o.title}</span>
        <span className="block truncate text-xs text-muted">
          {owner.name} · {labels.collaboration[o.collaborationType]} · {labels.workMode[o.workMode]}
        </span>
      </span>
      {o.isPaid && <Badge tone="success">{common.paid}</Badge>}
    </Link>
  );
}

/** Full card for listings and search results. */
export async function OpportunityCard({ opportunity: o, match, showStatus }: { opportunity: Opp & { description?: string }; match?: MatchResult | null; showStatus?: boolean }) {
  const { t, fmt, locale } = await getI18n();
  const { labels, common } = t.projects;
  const position = positionLabelOf(o.position, locale);
  const owner = ownerOf(o, common.aMember);
  const skills = (o.tags ?? []).filter((t) => t.kind === "SKILL").map((t) => t.tag);
  return (
    <article className="panel flex gap-3 p-4 transition-colors hover:border-line-strong">
      <MaybeLink href={owner.href} className="shrink-0" tabIndex={-1} aria-hidden>
        {owner.logo}
      </MaybeLink>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <p className="eyebrow !normal-case !tracking-normal text-signal">
              {common.lookingFor}
              {position && (
                <>
                  {" · "}
                  <Link href={`/opportunities?position=${o.position}`} className="font-semibold underline underline-offset-2 hover:text-ink" title={t.projects.opportunityCard.seeAllForPosition}>
                    {position}
                  </Link>
                </>
              )}
            </p>
            <h3 className="text-[15px] font-semibold leading-snug">
              {/* A 24 px tall target (WCAG 2.5.8) between the position and owner links. */}
              <Link href={`/opportunities/${o.id}`} className="inline-block py-0.5 hover:underline">
                {o.title}
              </Link>
            </h3>
            <p className="text-[13px] text-muted">
              <MaybeLink href={owner.href} className="link-subtle">
                {owner.name}
              </MaybeLink>{" "}
              · {fmt.timeAgo(o.publishedAt ?? o.createdAt)}
            </p>
          </div>
          {match && <MatchBadge score={match.score} />}
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {showStatus && o.status !== "OPEN" && <Badge tone="warn">{labels.opportunityStatus[o.status]}</Badge>}
          <Badge tone="signal">{labels.collaboration[o.collaborationType]}</Badge>
          <Badge>
            <MapPin className="size-3" aria-hidden />
            {labels.workMode[o.workMode]}
            {o.location ? ` · ${o.location}` : ""}
          </Badge>
          {o.experienceLevel && <Badge>{labels.experience[o.experienceLevel]}</Badge>}
          {o.isPaid ? <Badge tone="success">{o.compensation ? fill(common.paidWith, { details: o.compensation }) : common.paid}</Badge> : <Badge>{common.unpaid}</Badge>}
          {o.deadline && (
            <Badge>
              <CalendarClock className="size-3" aria-hidden /> {fill(common.applyBy, { date: fmt.date(o.deadline) })}
            </Badge>
          )}
          {o._count && o._count.applications > 0 && (
            <Badge>
              <Users className="size-3" aria-hidden /> {o._count.applications}
            </Badge>
          )}
        </div>
        {o.description && <p className="mt-2 line-clamp-2 text-sm text-ink-2">{o.description}</p>}
        {skills.length > 0 && <TagList tags={skills} max={6} className="mt-2.5" />}
        {match && match.reasons.filter((r) => r.positive).length > 0 && (
          <p className="mt-2 text-xs text-muted">
            <span className="font-medium text-ink-2">{t.projects.opportunityCard.why}</span>
            {match.reasons
              .filter((r) => r.positive)
              .slice(0, 2)
              .map((r) => matchReasonText(r, { reasons: t.projects.match.reasons, labels }))
              .join(" · ")}
          </p>
        )}
      </div>
    </article>
  );
}
