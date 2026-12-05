"use server";

import { headers } from "next/headers";
import { refresh } from "next/cache";
import type { ActionState } from "@/lib/action-state";
import { isLocale } from "@/lib/i18n/locales";
import { runAction } from "@/server/action-utils";
import { getViewer } from "@/server/auth/viewer";
import { ValidationError } from "@/server/errors";
import { assertSameOrigin } from "@/server/http";
import { setLocaleCookie } from "@/server/locale-cookie";
import { saveLocalePreference } from "@/server/locale-preference";

/**
 * The language switcher (footer and Settings → Account). Open to everyone: a signed-out visitor's
 * choice lives in the `locale` cookie only; a member's is also saved to their account (rate-limited),
 * so it follows them to other devices. Then the page re-renders in the new language.
 */
export async function setLocaleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return runAction(async () => {
    assertSameOrigin(await headers());
    const locale = formData.get("locale");
    if (!isLocale(locale)) throw new ValidationError("Choose a supported language.");
    const viewer = await getViewer();
    if (viewer) await saveLocalePreference(viewer, locale);
    await setLocaleCookie(locale);
    refresh();
  });
}
