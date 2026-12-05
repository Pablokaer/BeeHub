/**
 * Incident response: signs every member out (staff included) by deleting all sessions, and writes
 * one `auth.sessions_revoked_all` audit entry. See docs/ops/incident-response.md.
 *
 *   npm run security:sign-out-everyone -- --dry-run
 *   npm run security:sign-out-everyone -- --reason "INC-2026-001: session store exposed" --operator "pablo" --yes
 *
 * On the Docker Compose host, run it in the worker's image (it has the sources and tsx):
 *
 *   docker compose run --rm worker node_modules/.bin/tsx --conditions=react-server \
 *     scripts/security/sign-out-everyone.ts --reason "..." --operator "..." --yes
 *
 * --dry-run only counts the live sessions. Without --dry-run, --reason, --operator and --yes are
 * required. Members can sign in again at once; to keep an attacker out as well, rotate the
 * credential that leaked first (the runbook's rotation table).
 */
import "dotenv/config";
import { db } from "../../src/server/db";
import { revokeAllSessions } from "../../src/server/auth/service";

function parseArgs(argv: string[]) {
  const out: { dryRun: boolean; yes: boolean; reason?: string; operator?: string } = { dryRun: false, yes: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--yes") out.yes = true;
    else if (a === "--reason" || a === "--operator") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${a} needs a value`);
      if (a === "--reason") out.reason = value;
      else out.operator = value;
    } else throw new Error(`Unknown argument: ${a} (use --dry-run, --reason, --operator, --yes)`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.dryRun) {
    const live = await db.session.count({ where: { expiresAt: { gt: new Date() } } });
    const total = await db.session.count();
    console.log(JSON.stringify({ event: "auth.sessions_revoked_all.dry_run", liveSessions: live, totalSessions: total }));
    return 0;
  }
  if (!args.reason?.trim() || !args.operator?.trim()) throw new Error("--reason and --operator are required (both go into the audit log)");
  if (!args.yes) throw new Error("This signs out every member. Re-run with --yes to confirm, or with --dry-run to count sessions first.");
  const count = await revokeAllSessions({ reason: args.reason, operator: args.operator });
  console.log(JSON.stringify({ event: "auth.sessions_revoked_all", count }));
  return 0;
}

main()
  .then(async (code) => {
    await db.$disconnect();
    process.exit(code);
  })
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    await db.$disconnect().catch(() => {});
    process.exit(1);
  });
