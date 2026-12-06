"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@/lib/action-state";
import { ActionForm, Field, Input } from "./ui/form";
import { Button } from "./ui/button";

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** Copy for the recovery-codes panel, in the request's language (the page passes `t.auth.recoveryCodes`). */
export type RecoveryCodesLabels = {
  title: string;
  body: string;
  listLabel: string;
  copy: string;
  copied: string;
  download: string;
  done: string;
  copiedAnnouncement: string;
};

const ENGLISH: RecoveryCodesLabels = {
  title: "Save your recovery codes",
  body: "Each code signs you in once if you lose your authenticator. Store them somewhere safe, like a password manager. They won't be shown again.",
  listLabel: "Recovery codes",
  copy: "Copy codes",
  copied: "Copied",
  download: "Download",
  done: "I've saved them",
  copiedAnnouncement: "Recovery codes copied to the clipboard.",
};

/** Code field for authenticator apps: numeric keypad and one-time-code autofill (SMS-style suggestions). */
export function OneTimeCodeInput({ recovery = false, autoFocus = false }: { recovery?: boolean | undefined; autoFocus?: boolean | undefined }) {
  return recovery ? (
    <Input name="code" type="text" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} required autoFocus={autoFocus} maxLength={40} className="font-mono" />
  ) : (
    <Input name="code" type="text" inputMode="numeric" pattern="[0-9 ]*" autoComplete="one-time-code" required autoFocus={autoFocus} maxLength={7} className="font-mono tracking-[0.3em]" />
  );
}

/**
 * A form whose action returns fresh recovery codes (enrolment, regeneration). The codes are shown once,
 * in place of the form, until the user confirms they saved them; only then does the page refresh.
 */
export function RecoveryCodesForm({
  action,
  children,
  className,
  labels = ENGLISH,
}: {
  action: Action;
  children: ReactNode;
  className?: string;
  labels?: RecoveryCodesLabels;
}) {
  const router = useRouter();
  const [codes, setCodes] = useState<string[] | null>(null);
  const onSuccess = useCallback((state: ActionState) => {
    const data = state?.ok ? (state.data as { recoveryCodes?: string[] } | undefined) : undefined;
    if (data?.recoveryCodes) setCodes(data.recoveryCodes);
  }, []);
  if (codes) return <RecoveryCodes codes={codes} labels={labels} onDone={() => router.refresh()} />;
  return (
    <ActionForm action={action} onSuccess={onSuccess} className={className}>
      {children}
    </ActionForm>
  );
}

function RecoveryCodes({ codes, labels, onDone }: { codes: string[]; labels: RecoveryCodesLabels; onDone: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);
  // Move focus to the codes so screen reader users hear that the form was replaced.
  useEffect(() => heading.current?.focus(), []);
  const text = codes.join("\n");
  return (
    <div className="rounded-md border border-line bg-sunken p-4" role="region" aria-labelledby="recovery-codes-title">
      <h3 id="recovery-codes-title" ref={heading} tabIndex={-1} className="text-sm font-semibold focus:outline-none">
        {labels.title}
      </h3>
      <p className="mt-1 text-[13px] text-ink-2">
        {labels.body}
      </p>
      <ul className="mt-3 grid grid-cols-1 gap-1.5 font-mono text-sm sm:grid-cols-2" aria-label={labels.listLabel}>
        {codes.map((c) => (
          <li key={c} className="rounded bg-surface px-2 py-1">
            {c}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void navigator.clipboard?.writeText(text).then(() => setCopied(true));
          }}
        >
          {copied ? labels.copied : labels.copy}
        </Button>
        <a
          className="inline-flex h-9 items-center px-3 text-[13px] font-semibold text-ink-2 hover:text-ink"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(text + "\n")}`}
          download="beehub-recovery-codes.txt"
        >
          {labels.download}
        </a>
        <Button size="sm" onClick={onDone}>
          {labels.done}
        </Button>
      </div>
      <p className="sr-only" aria-live="polite">
        {copied ? labels.copiedAnnouncement : ""}
      </p>
    </div>
  );
}

/** Field wrapper for a code input, with the label and hint wired to it. */
export function CodeField({ label, hint, recovery, autoFocus }: { label: string; hint?: ReactNode; recovery?: boolean | undefined; autoFocus?: boolean | undefined }) {
  return (
    <Field label={label} name="code" hint={hint}>
      <OneTimeCodeInput recovery={recovery} autoFocus={autoFocus} />
    </Field>
  );
}
