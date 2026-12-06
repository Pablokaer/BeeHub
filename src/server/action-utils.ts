import "server-only";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import type { ActionState } from "@/lib/action-state";
import { fieldErrorsFrom, formToObject } from "@/lib/validation";
import { localizeActionState, localizeFieldErrors, localizeServerText } from "@/lib/i18n/server-text";
import type { Locale } from "@/lib/i18n/locales";
import { isAppError, ValidationError } from "./errors";
import { getLocale } from "./i18n";
import { logger } from "./logger";
import { runWithContext } from "./observability/context";
import { reportError } from "./observability/reporter";
import { incomingRequestId, recordRequest } from "./observability/request";

/** Validates input against a schema, throwing a ValidationError with field messages. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw new ValidationError(undefined, fieldErrorsFrom(result.error));
  return result.data;
}

export function parseForm<S extends z.ZodType>(schema: S, formData: FormData, arrays: string[] = []): z.output<S> {
  return parse(schema, formToObject(formData, arrays));
}

/**
 * Runs an action body and converts domain errors into ActionState. Framework control
 * flow (redirect, notFound) is re-thrown so Next.js can handle it. The body runs in a request
 * context (log lines carry the proxy's `requestId`), is counted in the request metrics, and
 * unhandled errors are reported. The result's message (an English service error, zod message or
 * toast) reaches the member in the request's language (src/lib/i18n/server-text.ts).
 */
export async function runAction<T>(fn: () => Promise<ActionState<T> | void>): Promise<ActionState<T>> {
  const requestId = await incomingRequestId();
  const startedAt = performance.now();
  return runWithContext({ requestId }, async () => {
    try {
      const r = await fn();
      recordRequest("action", "ok", startedAt);
      const state = { ...(r ?? { ok: true }), at: Date.now() } as ActionState<T>;
      return state?.message ? localizeActionState(await requestLocale(), state) : state;
    } catch (e) {
      try {
        unstable_rethrow(e);
      } catch (signal) {
        // redirect() after a successful mutation, notFound(): not failures.
        recordRequest("action", "ok", startedAt);
        throw signal;
      }
      if (isAppError(e)) {
        recordRequest("action", "client_error", startedAt);
        const locale = await requestLocale();
        return {
          ok: false,
          message: localizeServerText(locale, e.message),
          ...(e.fieldErrors && { fieldErrors: localizeFieldErrors(locale, e.fieldErrors) }),
          at: Date.now(),
        };
      }
      logger.error("action.unhandled", { err: e });
      await reportError(e, { source: "action", event: "action.unhandled" });
      recordRequest("action", "server_error", startedAt);
      return { ok: false, message: localizeServerText(await requestLocale(), "Something went wrong on our side. Please try again."), at: Date.now() };
    }
  });
}

/** The request's language for server text (I18N-05), or English outside a request (scripts, tests). */
async function requestLocale(): Promise<Locale> {
  try {
    return await getLocale();
  } catch (e) {
    unstable_rethrow(e);
    return "en";
  }
}

export const FLASH_COOKIE = "ch_flash";

/** Short-lived message shown after a redirect (read and cleared by the client). */
export async function setFlash(message: string, kind: "success" | "error" | "info" = "success") {
  (await cookies()).set(FLASH_COOKIE, JSON.stringify({ message: localizeServerText(await requestLocale(), message), kind }), {
    path: "/",
    maxAge: 30,
    sameSite: "lax",
    httpOnly: false,
  });
}
