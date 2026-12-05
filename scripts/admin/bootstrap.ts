/**
 * Creates the first ADMIN: npm run admin:bootstrap -- <email>
 *
 * Promotes an existing account (signed up through the app, email verified, active) to ADMIN. It runs
 * only while no ADMIN exists; after that, admins appoint moderators and admins in the moderation
 * console (/moderation/staff), where every change needs a recent second factor. The change is written
 * to the audit log as `moderation.role_changed` with no actor ("system"), and every session of the
 * account is revoked: sign in again, then enrol two-factor authentication to open /moderation.
 *
 * Needs DATABASE_URL with the app role (it updates "User" and writes "AuditLog"). In production the
 * worker image ships it bundled as dist/admin-bootstrap.cjs (scripts/build-worker.mjs), with no sources
 * or tsx, and runs it with the app's environment (docs/deploy/vps.md, "Create the first admin"):
 *   docker compose ... run --rm --no-deps worker node --conditions=react-server dist/admin-bootstrap.cjs you@example.com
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
