/**
 * Re-encrypts every stored two-factor (TOTP) secret under TWO_FACTOR_ENCRYPTION_KEY, step 3 of the key
 * rotation in docs/PRODUCTION.md ("Rotating TWO_FACTOR_ENCRYPTION_KEY"). Run it with the same environment
 * as the app: the new key in TWO_FACTOR_ENCRYPTION_KEY and the old one in TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS.
 *
 *   npm run security:reencrypt-2fa -- --dry-run                  # count what would change, write nothing
 *   npm run security:reencrypt-2fa -- --operator "<your name>"   # re-encrypt
 *
 * Idempotent and safe while the app runs. Exits with 1 when a secret could not be decrypted by either key:
 * do not remove the previous key until a run reports failed: 0 (or those members have re-enrolled).
 */
import "dotenv/config";
import { db } from "../../src/server/db";
import { env } from "../../src/server/env";
import { reencryptTwoFactorSecrets } from "../../src/server/auth/two-factor";

function parseArgs(args: string[]) {
  let dryRun = false;
  let operator: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--operator" && args[i + 1]) operator = (args[++i] ?? "").slice(0, 100);
    else throw new Error(`Unknown argument: ${a} (use --dry-run, --operator "<name>")`);
  }
  return { dryRun, operator };
}

async function main() {
  const { dryRun, operator } = parseArgs(process.argv.slice(2));
  const e = env();
  if (e.NODE_ENV === "production" && !e.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS.trim()) {
    console.warn("TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS is empty: only secrets already readable with the current key can be re-encrypted.");
  }
  const summary = await reencryptTwoFactorSecrets({ dryRun, operator });
  const { failedUserIds, ...counts } = summary;
  for (const id of failedUserIds) console.error(`failed  user ${id}: no configured key decrypts this secret`);
  console.log(JSON.stringify({ event: "security.reencrypt_two_factor.summary", dryRun, ...counts }));
  return summary.failed > 0 ? 1 : 0;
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
