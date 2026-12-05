import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Dependency vulnerability gate for CI. Runs `npm audit --json` (it reads only package-lock.json, so no
 * install is needed) and fails when a high or critical advisory is not in the allowlist, or when an
 * allowlist entry has expired. A plain `npm audit --audit-level=high` would fail on advisories that were
 * already triaged; the allowlist keeps those visible (and time-boxed) while every new one blocks.
 *
 *   node scripts/security/audit-gate.mjs [allowlist.json]
 *
 * The default allowlist is `.github/audit-allowlist.json`. Each entry needs `id` (the GHSA id),
 * `package`, `reason` and `expires` (YYYY-MM-DD; the entry stops counting after that day).
 */

export const BLOCKING = new Set(["high", "critical"]);

/**
 * @typedef {{ id: string, package: string, severity: string, title: string, url: string }} Advisory
 * @typedef {{ id: string, package: string, reason: string, expires: string }} AllowEntry
 */

/**
 * The advisories in an `npm audit --json` (v2) report. Each vulnerable package lists, under `via`, the
 * advisories that hit it directly (objects) and the packages it inherits a problem from (strings); only
 * the objects are advisories, so a single advisory is not counted once per dependent.
 * @param {any} report
 * @returns {Advisory[]}
 */
export function collectAdvisories(report) {
  if (report?.error) throw new Error(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`);
  if (!report?.vulnerabilities) throw new Error("npm audit returned no `vulnerabilities` field; is this an npm 7+ report?");
  /** @type {Map<string, Advisory>} */
  const byId = new Map();
  for (const vuln of Object.values(report.vulnerabilities)) {
    for (const via of /** @type {any[]} */ (vuln.via ?? [])) {
      if (typeof via !== "object" || via === null) continue;
      const url = String(via.url ?? "");
      const id = url.match(/GHSA(-[23456789cfghjmpqrvwx]{4}){3}/)?.[0] ?? `npm-${via.source}`;
      byId.set(`${id}:${via.name}`, { id, package: String(via.name), severity: String(via.severity), title: String(via.title ?? ""), url });
    }
  }
  return [...byId.values()];
}

/**
 * Checks the advisories against the allowlist on `today` (YYYY-MM-DD).
 * @param {Advisory[]} advisories
 * @param {AllowEntry[]} allowlist
 * @param {string} today
 */
export function evaluate(advisories, allowlist, today) {
  const errors = [];
  for (const entry of allowlist) {
    for (const field of ["id", "package", "reason", "expires"]) {
      if (typeof entry[field] !== "string" || entry[field].trim() === "") errors.push(`Allowlist entry ${JSON.stringify(entry)} is missing \`${field}\`.`);
    }
    if (typeof entry.expires === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(entry.expires)) errors.push(`Allowlist entry ${entry.id} has an invalid \`expires\` (use YYYY-MM-DD).`);
  }
  const live = allowlist.filter((e) => typeof e.expires === "string" && e.expires >= today);
  for (const entry of allowlist) {
    if (!live.includes(entry)) errors.push(`Allowlist entry ${entry.id} (${entry.package}) expired on ${entry.expires}: fix the dependency or re-triage and extend it.`);
  }
  const isAllowed = (/** @type {Advisory} */ a) => live.some((e) => e.id === a.id && e.package === a.package);
  const blocking = advisories.filter((a) => BLOCKING.has(a.severity) && !isAllowed(a));
  const allowed = advisories.filter((a) => BLOCKING.has(a.severity) && isAllowed(a));
  const stale = allowlist.filter((e) => !advisories.some((a) => a.id === e.id && a.package === e.package));
  return { ok: errors.length === 0 && blocking.length === 0, errors, blocking, allowed, stale };
}

function main() {
  const allowlistPath = process.argv[2] ?? ".github/audit-allowlist.json";
  /** @type {AllowEntry[]} */
  const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8")).advisories ?? [];
  // npm audit exits non-zero whenever it finds anything; the JSON on stdout is what matters.
  const run = spawnSync("npm", ["audit", "--json"], { encoding: "utf8", shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 });
  if (!run.stdout) {
    console.error(run.stderr || "npm audit produced no output");
    process.exit(2);
  }
  const advisories = collectAdvisories(JSON.parse(run.stdout));
  const result = evaluate(advisories, allowlist, new Date().toISOString().slice(0, 10));
  const line = (/** @type {Advisory} */ a) => `  ${a.severity.padEnd(8)} ${a.package}  ${a.id}  ${a.title}`;
  if (result.allowed.length) console.log(`Allowlisted (${allowlistPath}):\n${result.allowed.map(line).join("\n")}`);
  for (const entry of result.stale) console.log(`Note: allowlist entry ${entry.id} (${entry.package}) no longer matches any advisory; remove it.`);
  for (const error of result.errors) console.error(`Error: ${error}`);
  if (result.blocking.length) console.error(`New high or critical advisories:\n${result.blocking.map(line).join("\n")}\nUpgrade the dependency, or triage it and add it to ${allowlistPath} with a reason and an expiry date.`);
  if (!result.ok) process.exit(1);
  console.log(`No new high or critical advisories (${advisories.length} advisories in total).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
