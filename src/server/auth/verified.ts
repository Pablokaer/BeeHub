import "server-only";
import { env } from "../env";
import { EmailNotVerifiedError } from "../errors";
import type { Actor } from "./types";

/** Publishing operations require a verified email (configurable). Services call this too, so every path is covered. */
export function assertVerified(actor: Pick<Actor, "emailVerified">) {
  if (env().REQUIRE_EMAIL_VERIFICATION && !actor.emailVerified) throw new EmailNotVerifiedError();
}
