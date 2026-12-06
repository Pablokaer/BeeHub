"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Flag } from "lucide-react";
import type { ReportTarget } from "@/generated/prisma/enums";
import { useUiMessages } from "./i18n/use-ui";
import { reportAction } from "@/app/actions/social";
import { ActionForm, Field, Select, SubmitButton, Textarea } from "./ui/form";
import { Button } from "./ui/button";
import { returnDialogFocus } from "./ui/dialog-focus";

/**
 * Modal report form built on the native <dialog> element (focus trap and Escape for free). On close,
 * focus returns to `returnFocus`, the control that opened it (the browser's own return target may be
 * a menu item that has unmounted). Its text comes from the shared UI catalog in the request's language
 * (src/lib/i18n/messages/ui.ts, I18N-07).
 */
export function ReportDialog({ targetType, targetId, returnFocus, onClose }: { targetType: ReportTarget; targetId: string; returnFocus: RefObject<HTMLElement | null>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useUiMessages().report;
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={(e) => {
        onClose();
        returnDialogFocus(e.currentTarget, returnFocus.current);
      }}
      aria-labelledby="report-title"
      className="m-auto w-[min(92vw,420px)] rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40"
    >
      <ActionForm action={reportAction} onSuccess={() => ref.current?.close()} className="flex flex-col gap-4 p-5">
        <h2 id="report-title" className="flex items-center gap-2 text-base font-semibold">
          <Flag className="size-4 text-danger" aria-hidden /> {t.title}
        </h2>
        <input type="hidden" name="targetType" value={targetType} />
        <input type="hidden" name="targetId" value={targetId} />
        <Field label={t.problem} name="reason">
          <Select name="reason" defaultValue="SPAM" required>
            {Object.entries(t.reasons).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t.details} name="details" optional hint={t.detailsHint}>
          <Textarea name="details" rows={3} maxLength={1000} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => ref.current?.close()}>
            {t.cancel}
          </Button>
          <SubmitButton variant="danger">{t.send}</SubmitButton>
        </div>
      </ActionForm>
    </dialog>
  );
}

/** `ariaLabel` names the target when the visible label alone wouldn't (e.g. one button per message). */
export function ReportButton({ targetType, targetId, label, ariaLabel, className }: { targetType: ReportTarget; targetId: string; label?: string; ariaLabel?: string; className?: string }) {
  const ui = useUiMessages().report;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-label={ariaLabel} onClick={() => setOpen(true)} className={className ?? "inline-flex items-center gap-1 text-[13px] text-muted hover:text-danger"}>
        <Flag className="size-3.5" aria-hidden /> {label ?? ui.button}
      </button>
      {open && <ReportDialog targetType={targetType} targetId={targetId} returnFocus={trigger} onClose={() => setOpen(false)} />}
    </>
  );
}
