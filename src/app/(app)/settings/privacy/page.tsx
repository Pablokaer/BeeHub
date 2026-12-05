import type { Metadata } from "next";
import { requireViewerPage } from "@/server/auth/viewer";
import { getPrivacySettings } from "@/server/profiles";
import { getI18n } from "@/server/i18n";
import { updatePrivacyAction } from "@/app/actions/settings";
import { Panel } from "@/components/ui/misc";
import { ActionForm, Checkbox, Field, FormActions, Select, SubmitButton } from "@/components/ui/form";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getI18n();
  return { title: t.settings.privacy.title };
}

export default async function PrivacyPage() {
  const viewer = await requireViewerPage("/settings/privacy");
  const [p, { t }] = await Promise.all([getPrivacySettings(viewer), getI18n()]);
  const s = t.settings.privacy;
  return (
    <Panel>
      <ActionForm action={updatePrivacyAction} className="flex flex-col gap-5">
        <Field label={s.visibility} name="visibility">
          <Select name="visibility" defaultValue={p.visibility}>
            <option value="PUBLIC">{s.visibilityPublic}</option>
            <option value="MEMBERS">{s.visibilityMembers}</option>
          </Select>
        </Field>
        <Field label={s.connections} name="connectionsVisible">
          <Select name="connectionsVisible" defaultValue={p.connectionsVisible}>
            <option value="EVERYONE">{s.connectionsEveryone}</option>
            <option value="CONNECTIONS">{s.connectionsConnections}</option>
            <option value="ONLY_ME">{s.connectionsOnlyMe}</option>
          </Select>
        </Field>
        <Field label={s.messages} name="messagePermission" hint={s.messagesHint}>
          <Select name="messagePermission" defaultValue={p.messagePermission}>
            <option value="EVERYONE">{s.messagesEveryone}</option>
            <option value="CONNECTIONS">{s.messagesConnections}</option>
          </Select>
        </Field>
        <div className="flex flex-col gap-3">
          <Checkbox name="showLocation" label={s.showLocation} description={s.showLocationHint} defaultChecked={p.showLocation} />
          <Checkbox name="searchable" label={s.searchable} defaultChecked={p.searchable} />
          <Checkbox name="followApproval" label={s.followApproval} description={s.followApprovalHint} defaultChecked={p.followApproval} />
        </div>
        <FormActions>
          <SubmitButton>{s.save}</SubmitButton>
        </FormActions>
      </ActionForm>
    </Panel>
  );
}
