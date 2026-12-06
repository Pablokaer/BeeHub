import { Suspense } from "react";
import Link from "next/link";
import { ManageTabs } from "@/components/manage-tabs";
import { Skeleton } from "@/components/ui/misc";
import { getI18n } from "@/server/i18n";

export default function ManageOrgLayout({ children, params }: LayoutProps<"/orgs/[slug]/manage">) {
  return (
    <div className="mx-auto max-w-4xl">
      <Suspense fallback={<Skeleton className="mb-5 h-9 w-full" />}>
        <Header params={params} />
      </Suspense>
      {children}
    </div>
  );
}

async function Header({ params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, { t }] = await Promise.all([params, getI18n()]);
  const m = t.projects.manage;
  return (
    <>
      <p className="eyebrow mb-1">
        <Link href={`/o/${slug}`} className="link-subtle">
          /o/{slug}
        </Link>
      </p>
      <h1 className="mb-3 text-[22px] font-semibold">{m.orgTitle}</h1>
      <ManageTabs
        base={`/orgs/${slug}/manage`}
        label={m.tabsLabel}
        items={[
          { href: "", label: m.details },
          { href: "/members", label: m.members },
          { href: "/partners", label: m.partners },
          { href: "/settings", label: m.settings },
        ]}
      />
    </>
  );
}
