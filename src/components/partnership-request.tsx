"use client";

import { useState } from "react";
import { Handshake } from "lucide-react";
import { requestPartnershipAction } from "@/app/actions/teams";
import { ActionForm, Field, Select, SubmitButton, Textarea } from "./ui/form";
import { Button } from "./ui/button";
import { fill } from "@/lib/i18n/text";

/** Catalog strings (I18N-04), passed down by the server page. */
export type PartnershipRequestText = { propose: string; proposeTo: string; onBehalfOf: string; message: string; messageHint: string; sendRequest: string; cancel: string };

/** Lets a project/org admin propose a formal partnership to the entity being viewed. */
export function PartnershipRequest({ targetType, targetId, targetName, identities, t }: { targetType: "project" | "org"; targetId: string; targetName: string; identities: { value: string; label: string }[]; t: PartnershipRequestText }) {
  const [open, setOpen] = useState(false);
  if (identities.length === 0) return null;
  if (!open)
    return (
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <Handshake className="size-4" aria-hidden /> {t.propose}
      </Button>
    );
  return (
    <ActionForm action={requestPartnershipAction} onSuccess={() => setOpen(false)} className="mt-3 flex w-full flex-col gap-3 rounded-md border border-line bg-sunken/60 p-4">
      <p className="text-sm font-medium">{fill(t.proposeTo, { name: targetName })}</p>
      <input type="hidden" name="targetType" value={targetType} />
      <input type="hidden" name="targetId" value={targetId} />
      <Field label={t.onBehalfOf} name="from">
        <Select name="from" defaultValue={identities[0]?.value}>
          {identities.map((i) => (
            <option key={i.value} value={i.value}>
              {i.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t.message} name="message" optional hint={t.messageHint}>
        <Textarea name="message" rows={3} maxLength={1000} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          {t.cancel}
        </Button>
        <SubmitButton size="sm">{t.sendRequest}</SubmitButton>
      </div>
    </ActionForm>
  );
}
