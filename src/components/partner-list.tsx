import Link from "next/link";
import type { PartnerEntity } from "@/server/partnerships";
import { EntityLogo } from "./ui/avatar";
import { getI18n } from "@/server/i18n";

export async function PartnerList({ partners, wide }: { partners: { id: string; other: PartnerEntity }[]; wide?: boolean }) {
  const { t } = await getI18n();
  const c = t.projects.common;
  if (partners.length === 0) return <p className="text-sm text-muted">{c.noPartnersYet}</p>;
  return (
    <ul className={wide ? "grid gap-3 sm:grid-cols-2" : "flex flex-col gap-2"}>
      {partners.map(({ id, other }) => (
        <li key={id}>
          <Link href={other.href} className="flex items-center gap-3 rounded-md border border-line p-3 hover:border-line-strong">
            <EntityLogo name={other.name} imageKey={other.logoKey} kind={other.kind} size="sm" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{other.name}</span>
              <span className="block truncate text-xs text-muted">{other.kind === "project" ? c.project : c.organization}{other.summary ? ` · ${other.summary}` : ""}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
