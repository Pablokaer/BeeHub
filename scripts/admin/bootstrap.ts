/**
 * Creates the first ADMIN: npm run admin:bootstrap -- <email>
 *
 * Promotes an existing account (signed up through the app, email verified, active) to ADMIN. It runs
 * only while no ADMIN exists; after that, admins appoint moderators and admins in the moderation
 * console (/moderation/staff), where every change needs a recent second factor. The change is written
 * to the audit log as `moderation.role_changed` with no actor ("system"), and every session of the
 * account is revoked: sign in again, then enrol two-factor authentication to open /moderation.
 *
 * Needs DATABASE_URL with the app role (it updates "User" and writes "AuditLog"). In production it
 * runs from the image that has the sources and tsx (the worker's), e.g.
 *   docker compose run --rm worker npm run admin:bootstrap -- you@example.com
 *
 * Exit codes: 0 promoted, 1 refused (an admin exists, unknown or unverified account) or failed.
 */
import "dotenv/config";
import { bootstrapFirstAdmin } from "../../src/server/staff";
import { isAppError } from "../../src/server/errors";

const email = process.argv.slice(2).find((a) => !a.startsWith("-"));

if (!email) {
  console.error("Usage: npm run admin:bootstrap -- <email>");
  process.exit(1);
}

bootstrapFirstAdmin(email)
  .then((r) => {
    console.log(JSON.stringify({ event: "admin.bootstrapped", userId: r.id, username: r.username, from: r.from }));
    console.log(`@${r.username} is now an ADMIN. Their sessions were revoked: sign in again and enrol two-factor authentication to open /moderation.`);
    process.exit(0);
  })
  .catch((e) => {
    if (isAppError(e)) console.error(`Refused: ${e.message}`);
    else console.error(e);
    process.exit(1);
  });
