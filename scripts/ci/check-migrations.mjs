import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Destructive-migration guard for CI (LAUNCH-18). Migrations run while the previous image still serves
 * traffic (docs/deploy.md, "Migrations are forward-only"), so a migration must keep that image working.
 * This script checks only the migration folders that are new compared with the base branch, so migrations
 * already on `main` never fail it:
 *
 *   node scripts/ci/check-migrations.mjs [--base <ref>] [--dir <path>] [--all]
 *
 * `--base` defaults to `origin/main` (the merge base with HEAD is used, so commits that landed on main after
 * the branch was cut do not count as new). `--all` checks every folder instead, as a report.
 *
 * Errors (fail CI):
 *   - a migration that already exists on the base branch was edited, renamed or deleted;
 *   - a new folder is not named `<14-digit timestamp>_<snake_case_name>` or has no migration.sql;
 *   - a destructive statement: DROP TABLE / COLUMN / TYPE / VIEW / FUNCTION / SCHEMA / SEQUENCE / DOMAIN,
 *     TRUNCATE, a RENAME of a table, column, type, enum value, view, function or schema, `SET NOT NULL`
 *     without a default for that column in the same migration, or `ADD COLUMN ... NOT NULL` without a
 *     default on an existing table.
 * A destructive statement is accepted when the migration carries the marker
 *
 *   -- allow-destructive: <reason>
 *
 * which a reviewer must approve (it is reported as a notice on every run). The marker does not excuse the
 * other errors. Warnings (never fail): `CREATE INDEX` without CONCURRENTLY on an existing table (it blocks
 * writes while it builds), `ALTER COLUMN ... TYPE` (rewrites the table and may break the old image), and a
 * new folder that sorts before the newest migration on the base branch.
 */

export const MARKER = /^\s*--\s*allow-destructive:(.*)$/im;
const FOLDER_NAME = /^\d{14}_[a-z0-9_]+$/;
const IDENT = String.raw`(?:"(?:[^"]|"")*"|[A-Za-z_][\w$]*)`;
const QNAME = String.raw`${IDENT}(?:\s*\.\s*${IDENT})*`;

/**
 * @typedef {{ level: "error" | "warning", line: number, message: string }} Finding
 * @typedef {{ text: string, line: number }} Statement
 */

/**
 * Splits SQL into statements with comments removed and string literals emptied (`'...'` becomes `''`,
 * dollar-quoted bodies become `$$$$`), so keywords inside strings, comments and function bodies are not
 * matched. Each statement records the line it starts on.
 * @param {string} sql
 * @returns {Statement[]}
 */
export function splitStatements(sql) {
  /** @type {Statement[]} */
  const out = [];
  let buf = "";
  let line = 1;
  let start = 0;
  let i = 0;
  const push = () => {
    const text = buf.replace(/\s+/g, " ").trim();
    if (text) out.push({ text, line: start || line });
    buf = "";
    start = 0;
  };
  const advance = (/** @type {number} */ to) => {
    for (let k = i; k < to && k < sql.length; k++) if (sql[k] === "\n") line++;
    i = to;
  };
  while (i < sql.length) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      advance(end === -1 ? sql.length : end);
      buf += " ";
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1;
      let k = i + 2;
      while (k < sql.length && depth > 0) {
        if (sql[k] === "/" && sql[k + 1] === "*") { depth++; k += 2; }
        else if (sql[k] === "*" && sql[k + 1] === "/") { depth--; k += 2; }
        else k++;
      }
      advance(k);
      buf += " ";
      continue;
    }
    if (!/\s/.test(c) && !start && c !== ";") start = line;
    if (c === "'") {
      const escapes = /[eE]/.test(sql[i - 1] ?? "") && !/[\w$]/.test(sql[i - 2] ?? "");
      let k = i + 1;
      while (k < sql.length) {
        if (escapes && sql[k] === "\\") { k += 2; continue; }
        if (sql[k] === "'") {
          if (sql[k + 1] === "'") { k += 2; continue; }
          break;
        }
        k++;
      }
      advance(k + 1);
      buf += "''";
      continue;
    }
    if (c === '"') {
      let k = i + 1;
      while (k < sql.length) {
        if (sql[k] === '"') {
          if (sql[k + 1] === '"') { k += 2; continue; }
          break;
        }
        k++;
      }
      buf += sql.slice(i, k + 1);
      advance(k + 1);
      continue;
    }
    if (c === "$" && !/[\w$]/.test(sql[i - 1] ?? "")) {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        advance(end === -1 ? sql.length : end + tag.length);
        buf += "$$$$";
        continue;
      }
    }
    if (c === ";") {
      advance(i + 1);
      push();
      continue;
    }
    buf += c;
    advance(i + 1);
  }
  push();
  return out;
}

/** The comparable name of a (possibly schema-qualified) identifier: the last part, unquoted. */
function key(/** @type {string} */ name) {
  const last = name.match(new RegExp(IDENT, "g"))?.at(-1) ?? name;
  return last.startsWith('"') ? last.slice(1, -1).replace(/""/g, '"') : last.toLowerCase();
}

/** Splits on commas outside parentheses. */
function splitTopLevel(/** @type {string} */ text) {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    if (!quoted) {
      if (c === "(") depth++;
      else if (c === ")") depth--;
      else if (c === "," && depth === 0) { parts.push(cur.trim()); cur = ""; continue; }
    }
    cur += c;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/**
 * Checks one migration's SQL.
 * @param {string} sql
 * @returns {{ destructive: Finding[], warnings: Finding[], marker: string | null, markerProblem: string | null }}
 */
export function analyzeMigration(sql) {
  /** @type {Finding[]} */
  const destructive = [];
  /** @type {Finding[]} */
  const warnings = [];
  const statements = splitStatements(sql);
  const created = new Set();
  /** @type {Set<string>} columns given a default in this migration, as "table.column" */
  const defaults = new Set();
  /** @type {{ table: string, column: string, line: number }[]} */
  const setNotNull = [];
  const bad = (/** @type {number} */ line, /** @type {string} */ message) => destructive.push({ level: "error", line, message });
  const warn = (/** @type {number} */ line, /** @type {string} */ message) => warnings.push({ level: "warning", line, message });

  for (const { text, line } of statements) {
    let m;
    if ((m = text.match(new RegExp(String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})`, "i")))) {
      created.add(key(m[1]));
      continue;
    }
    if ((m = text.match(new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:${QNAME}\s+)?ON\s+(?:ONLY\s+)?(${QNAME})`, "i")))) {
      if (!m[1] && !created.has(key(m[2]))) {
        warn(line, `CREATE INDEX on the existing table ${m[2]} without CONCURRENTLY blocks writes to it while the index builds. On a large table, use CREATE INDEX CONCURRENTLY in a migration of its own.`);
      }
      continue;
    }
    if ((m = text.match(/^DROP\s+(TABLE|SCHEMA|VIEW|MATERIALIZED\s+VIEW|TYPE|DOMAIN|SEQUENCE|FUNCTION)\b/i))) {
      bad(line, `DROP ${m[1].toUpperCase().replace(/\s+/g, " ")} breaks the previous release, which still uses it during the deploy. Stop using it in one release and drop it in a later one.`);
      continue;
    }
    if (/^TRUNCATE\b/i.test(text)) {
      bad(line, "TRUNCATE deletes every row while the previous release is still serving.");
      continue;
    }
    if ((m = text.match(new RegExp(String.raw`^ALTER\s+(TYPE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|SCHEMA|SEQUENCE|DOMAIN)\s+(?:IF\s+EXISTS\s+)?(${QNAME}).*?\sRENAME\s+(?!CONSTRAINT\b)`, "i")))) {
      bad(line, `Renaming ${m[1].toUpperCase().replace(/\s+/g, " ")} ${m[2]} (or one of its values) breaks the previous release, which still uses the old name.`);
      continue;
    }
    m = text.match(new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QNAME})\s*\*?\s+([\s\S]*)$`, "i"));
    if (!m) continue;
    const table = m[1];
    const isNew = created.has(key(table));
    for (const action of splitTopLevel(m[2])) {
      let a;
      if ((a = action.match(new RegExp(String.raw`^RENAME\s+(?!CONSTRAINT\b)(?:COLUMN\s+)?(${IDENT}\s+)?TO\b`, "i")))) {
        if (!isNew) bad(line, `Renaming ${a[1] ? `the column ${a[1].trim()} of ${table}` : `the table ${table}`} breaks the previous release, which still uses the old name. Add the new one, copy, and drop the old one in a later release.`);
      } else if ((a = action.match(new RegExp(String.raw`^DROP\s+(?!CONSTRAINT\b)(?:COLUMN\s+)?(?:IF\s+EXISTS\s+)?(${IDENT})`, "i")))) {
        if (!isNew) bad(line, `Dropping the column ${a[1]} of ${table} breaks the previous release, which still reads or writes it. Stop using it in one release and drop it in a later one.`);
      } else if ((a = action.match(new RegExp(String.raw`^ALTER\s+(?:COLUMN\s+)?(${IDENT})\s+(.*)$`, "i")))) {
        const rest = a[2];
        if (/^SET\s+DEFAULT\b/i.test(rest)) defaults.add(`${key(table)}.${key(a[1])}`);
        else if (/^SET\s+NOT\s+NULL\b/i.test(rest)) { if (!isNew) setNotNull.push({ table, column: a[1], line }); }
        else if (/^(?:SET\s+DATA\s+)?TYPE\b/i.test(rest)) warn(line, `Changing the type of ${table}.${a[1]} rewrites the table under an exclusive lock and may break the previous release.`);
      } else if ((a = action.match(new RegExp(String.raw`^ADD\s+(?!CONSTRAINT\b|PRIMARY\b|UNIQUE\b|FOREIGN\b|CHECK\b|EXCLUDE\b)(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(${IDENT})\s+(.*)$`, "i")))) {
        const def = a[2];
        if (!isNew && /\bNOT\s+NULL\b/i.test(def) && !/\b(?:DEFAULT|GENERATED)\b/i.test(def)) {
          bad(line, `Adding the NOT NULL column ${a[1]} to ${table} without a default makes every insert of the previous release fail. Add it with a default, or nullable and backfill first.`);
        }
      }
    }
  }
  for (const { table, column, line } of setNotNull) {
    if (!defaults.has(`${key(table)}.${key(column)}`)) {
      bad(line, `SET NOT NULL on ${table}.${column} without a default makes inserts of the previous release that omit it fail. Set a default in the same migration, or make the column NOT NULL in a later release.`);
    }
  }

  const raw = sql.match(MARKER);
  let marker = null;
  let markerProblem = null;
  if (raw) {
    const reason = raw[1].trim();
    if (!reason || /^<.*>$/.test(reason)) markerProblem = "The allow-destructive marker needs a real reason: -- allow-destructive: <why the previous release is unaffected>";
    else marker = reason;
  }
  return { destructive, warnings, marker, markerProblem };
}

/**
 * @param {string[]} args
 * @param {string} cwd
 */
function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * Compares the migrations directory of the working tree with the merge base of `base` and HEAD.
 * @param {{ cwd: string, base: string, dir: string }} options
 * @returns {{ mergeBase: string, baseFolders: string[], newFolders: string[], edited: string[] }}
 */
export function compareWithBase({ cwd, base, dir }) {
  let mergeBase;
  try {
    mergeBase = git(["merge-base", base, "HEAD"], cwd);
  } catch {
    throw new Error(`Cannot find the merge base of ${base} and HEAD. Fetch the base branch first (actions/checkout with fetch-depth: 0, or git fetch origin main).`);
  }
  const prefix = dir.replace(/\\/g, "/").replace(/\/$/, "");
  const listed = git(["ls-tree", "-d", "--name-only", `${mergeBase}:${prefix}`], cwd);
  const baseFolders = listed ? listed.split("\n").filter(Boolean).sort() : [];
  const baseSet = new Set(baseFolders);
  const absDir = path.resolve(cwd, dir);
  const headFolders = existsSync(absDir) ? readdirSync(absDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  const newFolders = headFolders.filter((name) => !baseSet.has(name)).sort();
  const changed = git(["diff", "--name-only", "--no-renames", mergeBase, "--", prefix], cwd).split("\n").filter(Boolean);
  const edited = changed.filter((file) => {
    const folder = file.slice(prefix.length + 1).split("/")[0];
    return file.slice(prefix.length + 1).includes("/") && baseSet.has(folder);
  });
  return { mergeBase, baseFolders, newFolders, edited };
}

/**
 * Runs the whole check and returns its findings, one line each, plus whether it passed.
 * @param {{ cwd: string, base: string, dir: string, all?: boolean }} options
 */
export function checkMigrations({ cwd, base, dir, all = false }) {
  /** @type {{ level: "error" | "warning" | "notice", file: string, line?: number, message: string }[]} */
  const results = [];
  /** @type {string[]} */
  let folders;
  if (all) {
    const absDir = path.resolve(cwd, dir);
    folders = readdirSync(absDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  } else {
    const cmp = compareWithBase({ cwd, base, dir });
    for (const file of cmp.edited) {
      results.push({ level: "error", file, message: `This migration is already on ${base}. Never edit, rename or delete an applied migration; fix forward with a new one.` });
    }
    const newest = cmp.baseFolders.at(-1);
    for (const folder of cmp.newFolders) {
      if (newest && folder < newest) {
        results.push({ level: "warning", file: `${dir}/${folder}`, message: `Sorts before ${newest}, the newest migration on ${base}. Rename the folder to a later timestamp so migrations apply in order everywhere.` });
      }
    }
    folders = cmp.newFolders;
  }
  for (const folder of folders) {
    const rel = `${dir}/${folder}/migration.sql`.replace(/\\/g, "/");
    if (!all && !FOLDER_NAME.test(folder)) {
      results.push({ level: "error", file: `${dir}/${folder}`, message: "Migration folders are named <14-digit timestamp>_<snake_case_name>, for example 20261206184000_add_widget." });
    }
    const abs = path.resolve(cwd, rel);
    if (!existsSync(abs)) {
      results.push({ level: "error", file: `${dir}/${folder}`, message: "The migration folder has no migration.sql." });
      continue;
    }
    const report = analyzeMigration(readFileSync(abs, "utf8"));
    if (report.markerProblem) results.push({ level: "error", file: rel, message: report.markerProblem });
    for (const f of report.destructive) {
      if (report.marker) results.push({ level: "notice", file: rel, line: f.line, message: `Allowed by "allow-destructive: ${report.marker}" (a reviewer must approve it): ${f.message}` });
      else results.push({ level: "error", file: rel, line: f.line, message: `${f.message} If the previous release really is unaffected, add "-- allow-destructive: <reason>" to the migration for a reviewer to approve.` });
    }
    for (const f of report.warnings) results.push({ level: "warning", file: rel, line: f.line, message: f.message });
  }
  return { folders, results, ok: !results.some((r) => r.level === "error") };
}

function main() {
  const args = process.argv.slice(2);
  const opt = (/** @type {string} */ name, /** @type {string} */ fallback) => {
    const i = args.indexOf(name);
    return i === -1 ? fallback : (args[i + 1] ?? fallback);
  };
  const base = opt("--base", process.env.MIGRATION_BASE || "origin/main");
  const dir = opt("--dir", "prisma/migrations");
  const all = args.includes("--all");
  let outcome;
  try {
    outcome = checkMigrations({ cwd: process.cwd(), base, dir, all });
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const gha = process.env.GITHUB_ACTIONS === "true";
  for (const r of outcome.results) {
    const where = `${r.file}${r.line ? `:${r.line}` : ""}`;
    if (gha) console.log(`::${r.level} file=${r.file}${r.line ? `,line=${r.line}` : ""}::${r.message.replace(/%/g, "%25").replace(/\r?\n/g, "%0A")}`);
    else (r.level === "error" ? console.error : console.log)(`${r.level}: ${where}: ${r.message}`);
  }
  const scope = all ? "every migration" : `${outcome.folders.length} new migration folder(s) compared with ${base}`;
  if (!outcome.ok) {
    console.error(`Migration guard failed (${scope}). See CONTRIBUTING.md / docs/deploy.md on expand and contract.`);
    process.exit(1);
  }
  console.log(`Migration guard passed (${scope}).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
