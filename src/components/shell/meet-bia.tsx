"use client";

import Link from "next/link";
import { useRef } from "react";
import { X } from "lucide-react";
import { PixelIcon } from "../colmeia/pixel-icon";
import { returnDialogFocus } from "../ui/dialog-focus";
import type { Messages } from "@/lib/i18n/messages/en";

/**
 * "Meet Bia" opens a small modal about the mascot. Native <dialog>: Escape and the close
 * button dismiss it, and focus returns to the trigger.
 */
export function MeetBia({ t, closeLabel }: { t: Messages["bia"]; closeLabel: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    dialog.current?.close();
  };
  return (
    <>
      <button ref={trigger} type="button" className="cm-queen" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <PixelIcon name="crown" size={18} /> {t.trigger}
      </button>
      <dialog ref={dialog} className="cm-dialog" aria-labelledby="meet-bia-title" onClose={(e) => returnDialogFocus(e.currentTarget, trigger.current)}>
        <div className="cm-dialog-head">
          <h2 id="meet-bia-title">{t.title}</h2>
          <button type="button" onClick={close} aria-label={closeLabel} className="grid size-11 place-items-center hover:bg-sunken">
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="flex flex-col gap-3 p-4 text-sm">
          <div className="relative inline-block w-fit">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/bia-logo-v2.png" alt={t.imageAlt} width={106} height={106} className="cm-pixel object-contain" />
            <span className="absolute right-0 top-0 rotate-12">
              <PixelIcon name="crown" size={27} />
            </span>
          </div>
          <p>{t.about}</p>
          <p>{t.start}</p>
          <Link href="/opportunities" onClick={close} className="link inline-flex min-h-11 items-center font-semibold">
            {t.cta}
          </Link>
        </div>
      </dialog>
    </>
  );
}
