/**
 * Copies every file referenced by MediaAsset rows from local storage (UPLOAD_DIR) to the S3 bucket
 * configured by S3_* (STORAGE_DRIVER does not need to be s3 yet):
 *
 *   npm run storage:migrate -- --dry-run   # report what would be copied, write nothing
 *   npm run storage:migrate                # copy
 *
 * Idempotent: objects already in the bucket with the same size are skipped, so it can be re-run
 * after an interruption, and once more right before switching STORAGE_DRIVER=s3 to catch uploads
 * made in between. Exits with 1 when any copy failed.
 */
import "dotenv/config";
import { db } from "../../src/server/db";
import { env } from "../../src/server/env";
import { LocalStorage, s3StorageFromEnv } from "../../src/server/storage";
import { mediaAssetRefs, migrateMedia } from "../../src/server/storage/migrate";

async function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== "--dry-run" && a !== "--verbose");
  if (unknown.length) throw new Error(`Unknown arguments: ${unknown.join(" ")} (use --dry-run, --verbose)`);
  const dryRun = args.includes("--dry-run");
  const verbose = args.includes("--verbose");

  const e = env();
  const source = new LocalStorage(e.UPLOAD_DIR);
  const target = s3StorageFromEnv(e);
  console.log(`${dryRun ? "[dry run] " : ""}Copying media from ${source.root} to s3://${target.bucket}${e.S3_ENDPOINT ? ` (${e.S3_ENDPOINT})` : ""}`);

  const summary = await migrateMedia({
    source,
    target,
    refs: mediaAssetRefs(),
    dryRun,
    onEvent: ({ key, result, error }) => {
      if (result === "failed") console.error(`failed  ${key}: ${error instanceof Error ? error.message : String(error)}`);
      else if (result === "missing") console.warn(`missing ${key} (not in ${source.root})`);
      else if (verbose) console.log(`${result.padEnd(7)} ${key}`);
    },
  });

  console.log(JSON.stringify({ event: "storage.migrate.summary", ...summary }));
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
