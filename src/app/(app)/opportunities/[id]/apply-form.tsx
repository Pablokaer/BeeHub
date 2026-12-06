"use client";

import { applyAction } from "@/app/actions/opportunities";
import { ActionForm, Field, Input, Select, SubmitButton, Textarea } from "@/components/ui/form";
import { useSwapFocus } from "@/components/ui/swap-focus";
import type { ProjectsMessages } from "@/lib/i18n/messages/projects";

export function ApplyForm({ opportunityId, orgs, t }: { opportunityId: string; orgs: { id: string; name: string }[]; t: ProjectsMessages["applyForm"] }) {
  // Applying swaps this form for the Withdraw button, and withdrawing brings the form back.
  const swap = `application:${opportunityId}`;
  const messageRef = useSwapFocus<HTMLTextAreaElement>(swap);
  return (
    <ActionForm action={applyAction} swapFocus={swap} className="flex flex-col gap-3">
      <input type="hidden" name="opportunityId" value={opportunityId} />
      <Field label={t.fit} name="message" hint={t.fitHint}>
        <Textarea ref={messageRef} name="message" rows={6} required minLength={20} maxLength={3000} />
      </Field>
      <Field label={t.portfolio} name="portfolioUrl" optional>
        <Input name="portfolioUrl" type="url" placeholder="https://" />
      </Field>
      {orgs.length > 0 && (
        <Field label={t.applyAs} name="organizationId" hint={t.applyAsHint}>
          <Select name="organizationId" defaultValue="">
            <option value="">{t.myself}</option>
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <SubmitButton pendingLabel={t.sending}>{t.submit}</SubmitButton>
    </ActionForm>
  );
}
