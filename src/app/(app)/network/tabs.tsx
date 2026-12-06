import { Tabs } from "@/components/ui/misc";
import { getI18n } from "@/server/i18n";

/** Reads the locale: render inside a Suspense boundary (the (app) loading.tsx). */
export async function NetworkTabs({ active, counts }: { active: "connections" | "requests" | "invitations"; counts?: { requests?: number; invitations?: number } }) {
  const t = (await getI18n()).t.profiles.network;
  return (
    <Tabs
      label={t.tabsLabel}
      items={[
        { href: "/network", label: t.tabs.connections, active: active === "connections" },
        { href: "/network/requests", label: t.tabs.requests, active: active === "requests", count: counts?.requests },
        { href: "/network/invitations", label: t.tabs.invitations, active: active === "invitations", count: counts?.invitations },
      ]}
    />
  );
}
