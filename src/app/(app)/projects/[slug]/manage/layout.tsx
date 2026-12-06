import { Suspense } from "react";
import Link from "next/link";
import { ManageTabs } from "@/components/manage-tabs";
import { Skeleton } from "@/components/ui/misc";
import { getI18n } from "@/server/i18n";

export default function ManageProjectLayout({ children, params }: LayoutProps<"/projects/[slug]/manage">) {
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
  const base = `/projects/${slug}/manage`;
  return (
    <>
      <p className="eyebrow mb-1">
        <Link href={`/p/${slug}`} className="link-subtle">
          /p/{slug}
        </Link>
      </p>
      <h1 className="mb-3 text-[22px] font-semibold">{m.projectTitle}</h1>
      <ManageTabs
        base={base}
        label={m.tabsLabel}
        items={[
          { href: "", label: m.details },
          { href: "/team", label: m.team },
          { href: "/partners", label: m.partners },
          { href: "/gallery", label: m.gallery },
          { href: "/settings", label: m.settings },
        ]}
      />
    </>
  );
}
