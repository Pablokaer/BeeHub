import { Suspense } from "react";
import { ManageTabs } from "@/components/manage-tabs";
import { getI18n } from "@/server/i18n";

/** Title and tabs, in the request's language (so they render inside the boundary). */
async function SettingsHeader() {
  const { t } = await getI18n();
  const s = t.settings;
  return (
    <>
      <h1 className="mb-3 text-[22px] font-semibold">{s.title}</h1>
      <ManageTabs
        base="/settings"
        label={s.title}
        items={[
          { href: "", label: s.tabs.account },
          { href: "/security", label: s.tabs.security },
          { href: "/privacy", label: s.tabs.privacy },
          { href: "/notifications", label: s.tabs.notifications },
          { href: "/blocked", label: s.tabs.blocked },
          { href: "/data", label: s.tabs.data },
        ]}
      />
    </>
  );
}

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl">
      <Suspense
        fallback={
          <div aria-hidden="true">
            <div className="mb-3 h-[33px]" />
            <div className="mb-5 h-9 border-b border-line" />
          </div>
        }
      >
        <SettingsHeader />
      </Suspense>
      {children}
    </div>
  );
}
