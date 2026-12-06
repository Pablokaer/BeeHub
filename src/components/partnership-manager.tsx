import Link from "next/link";
import type { PartnerEntity } from "@/server/partnerships";
import type { PartnershipStatus } from "@/generated/prisma/enums";
import { getI18n } from "@/server/i18n";
import type { ProjectsMessages } from "@/lib/i18n/messages/projects";
import type { Formatter } from "@/lib/format";
import { cancelPartnershipAction, endPartnershipAction, respondPartnershipAction } from "@/app/actions/teams";
import { ActionButton } from "./ui/action-button";
import { EntityLogo } from "./ui/avatar";
import { EmptyState, Panel, SectionTitle } from "./ui/misc";

type Row = { id: string; status: PartnershipStatus; message: string | null; createdAt: Date; direction: "outgoing" | "incoming"; other: PartnerEntity };

function Item({ row, children, t, fmt }: { row: Row; children?: React.ReactNode; t: ProjectsMessages; fmt: Formatter }) {
  return (
    <li className="flex flex-wrap items-start gap-3 py-3">
      <EntityLogo name={row.other.name} imageKey={row.other.logoKey} kind={row.other.kind} size="sm" />
      <div className="min-w-0 flex-1">
        <Link href={row.other.href} className="text-sm font-medium hover:underline">
          {row.other.name}
        </Link>
        <p className="text-xs text-muted">
          {row.other.kind === "project" ? t.common.project : t.common.organization} · {fmt.timeAgo(row.createdAt)}
        </p>
        {row.message && <p className="prose-plain mt-1 text-[13px] text-ink-2">“{row.message}”</p>}
      </div>
      <div className="flex gap-1.5">{children}</div>
    </li>
  );
}

/** Incoming, outgoing and active partnerships for a project or organization. */
export async function PartnershipManager({ rows, canManage }: { rows: Row[]; canManage: boolean }) {
  const { t: catalog, fmt } = await getI18n();
  const t = catalog.projects;
  const s = t.partners;
  const incoming = rows.filter((r) => r.status === "PENDING" && r.direction === "incoming");
  const outgoing = rows.filter((r) => r.status === "PENDING" && r.direction === "outgoing");
  const active = rows.filter((r) => r.status === "ACTIVE");
  return (
    <div className="flex flex-col gap-4">
      {incoming.length > 0 && (
        <Panel>
          <SectionTitle>{s.requestsToReview}</SectionTitle>
          <ul className="divide-y divide-line">
            {incoming.map((r) => (
              <Item key={r.id} row={r} t={t} fmt={fmt}>
                {canManage && (
                  <>
                    <ActionButton action={respondPartnershipAction} fields={{ partnershipId: r.id, accept: "true" }} variant="primary">
                      {s.accept}
                    </ActionButton>
                    <ActionButton action={respondPartnershipAction} fields={{ partnershipId: r.id, accept: "false" }}>
                      {s.decline}
                    </ActionButton>
                  </>
                )}
              </Item>
            ))}
          </ul>
        </Panel>
      )}
      <Panel>
        <SectionTitle>{s.active}</SectionTitle>
        {active.length === 0 ? (
          <EmptyState title={s.emptyTitle}>{s.emptyBody}</EmptyState>
        ) : (
          <ul className="divide-y divide-line">
            {active.map((r) => (
              <Item key={r.id} row={r} t={t} fmt={fmt}>
                {canManage && (
                  <ActionButton action={endPartnershipAction} fields={{ partnershipId: r.id }} variant="ghost" confirm={s.endConfirm}>
                    {s.end}
                  </ActionButton>
                )}
              </Item>
            ))}
          </ul>
        )}
      </Panel>
      {outgoing.length > 0 && (
        <Panel>
          <SectionTitle>{s.sentRequests}</SectionTitle>
          <ul className="divide-y divide-line">
            {outgoing.map((r) => (
              <Item key={r.id} row={r} t={t} fmt={fmt}>
                {canManage && (
                  <ActionButton action={cancelPartnershipAction} fields={{ partnershipId: r.id }} variant="ghost">
                    {t.common.cancel}
                  </ActionButton>
                )}
              </Item>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
