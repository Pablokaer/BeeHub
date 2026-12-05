import type { Metadata } from "next";
import { requireViewerPage } from "@/server/auth/viewer";
import { getNotificationPreferences } from "@/server/notifications";
import { getI18n } from "@/server/i18n";
import { configurableNotificationTypes } from "@/lib/constants";
import { fill } from "@/lib/i18n/text";
import { updateNotificationPrefsAction } from "@/app/actions/settings";
import { Panel } from "@/components/ui/misc";
import { ActionForm, FormActions, SubmitButton } from "@/components/ui/form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.settings.notifications.title };
}

export default async function NotificationSettingsPage() {
  const viewer = await requireViewerPage("/settings/notifications");
  const [prefs, { t }] = await Promise.all([getNotificationPreferences(viewer), getI18n()]);
  const s = t.settings.notifications;
  const byType = new Map(prefs.map((p) => [p.type, p]));
  const types = configurableNotificationTypes;
  return (
    <Panel>
      <p className="mb-4 text-sm text-muted">{fill(s.intro, { email: viewer.email })}</p>
      <ActionForm action={updateNotificationPrefsAction}>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
              <th scope="col" className="py-2 font-semibold">
                {s.activity}
              </th>
              <th scope="col" className="w-20 py-2 text-center font-semibold">
                {s.inApp}
              </th>
              <th scope="col" className="w-20 py-2 text-center font-semibold">
                {s.email}
              </th>
            </tr>
          </thead>
          <tbody>
            {types.map((type) => {
              const p = byType.get(type);
              const label = s.types[type];
              return (
                <tr key={type} className="border-b border-line last:border-0">
                  <th scope="row" className="py-2.5 text-left font-normal">
                    {label}
                  </th>
                  <td className="text-center">
                    <input type="checkbox" name={`inApp:${type}`} defaultChecked={p ? p.inApp : true} aria-label={fill(s.inAppLabel, { type: label })} className="size-4 accent-[var(--c-accent)]" />
                  </td>
                  <td className="text-center">
                    <input type="checkbox" name={`email:${type}`} defaultChecked={p ? p.email : false} aria-label={fill(s.emailLabel, { type: label })} className="size-4 accent-[var(--c-accent)]" />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <FormActions className="mt-4">
          <SubmitButton>{s.save}</SubmitButton>
        </FormActions>
      </ActionForm>
    </Panel>
  );
}
