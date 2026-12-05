import "server-only";
import { isLocale, type Locale } from "@/lib/i18n/locales";
import type { Actor } from "./auth/types";
import { db } from "./db";
import { ValidationError } from "./errors";
import { rateLimit } from "./security/rate-limit";

/** Saves the member's interface language (I18N-01). Only ever their own row: the actor is the signed-in viewer. */
export async function saveLocalePreference(actor: Actor, locale: unknown): Promise<Locale> {
  if (!isLocale(locale)) throw new ValidationError("Choose a supported language.");
  await rateLimit("localeUpdate", actor.id);
  await db.user.update({ where: { id: actor.id }, data: { locale } });
  return locale;
}
