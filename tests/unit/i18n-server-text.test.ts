import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LOCALES, type Locale } from "@/lib/i18n/locales";
import { uiEn, uiMessages } from "@/lib/i18n/messages/ui";
import { localizeActionState, localizeServerText, SERVER_TEXT_AREAS, serverTextTables } from "@/lib/i18n/server-text";
import { sectionTable, translateText, type TextTable } from "@/lib/i18n/text";
import {
  EmailNotVerifiedError, ForbiddenError, NotFoundError, PayloadTooLargeError, RateLimitError, StepUpRequiredError, UnauthenticatedError, ValidationError,
} from "@/server/errors";

/** I18N-06 (#241): one translation step for server text, one table per area, one wording for shared errors. */

const ROOT = path.resolve(import.meta.dirname, "../..");
const TRANSLATED = LOCALES.filter((l): l is Exclude<Locale, "en"> => l !== "en");

/** Translated by the server-text step, or (for /api/uploads, read in the browser) by the upload widget's table. */
function translated(locale: Exclude<Locale, "en">, text: string): boolean {
  if (localizeServerText(locale, text) !== text) return true;
  return translateText(text, sectionTable(uiEn.imageUpload.errors, uiMessages[locale].imageUpload.errors)) !== text;
}

/**
 * Messages only staff see, on screens that stay English by design (docs/ARCHITECTURE.md, I18N-05): the
 * moderation console, account recovery, staff appointment and the operator scripts. Anything a member
 * can meet needs a translation instead of an entry here.
 */
const STAFF_ONLY = new Set([
  // src/server/appeals.ts (resolving an appeal)
  "This appeal was already reviewed.",
  "You made the original decision, so another moderator has to review this appeal.",
  // src/server/moderation.ts (resolving reports, suspensions)
  "You filed this report, so another moderator has to handle it.",
  "This involves you or your content, so another moderator has to handle it.",
  "That action doesn't apply to this kind of report.",
  "This message was already removed.",
  "You can't change your own account status.",
  "You can't suspend this account.",
  "This account is deactivated, so there's nothing to suspend.",
  "This account is already suspended.",
  "This account isn't suspended.",
  "An administrator suspended this account, so only an administrator can lift the suspension.",
  // src/app/actions/social.ts (moderation console actions)
  "Unknown action.",
  "Unknown decision.",
  // src/server/auth/recovery.ts (staff account recovery)
  "Enter a current code from your authenticator app to recover an account.",
  "Choose what to recover: two-factor, the email address, or both.",
  "You can't recover your own account. Ask another administrator.",
  "That account doesn't exist.",
  "This account is suspended. Lift the suspension first if it should be recovered.",
  "This account has no two-factor authentication to reset. If the member forgot their password, they can reset it from the sign-in page.",
  "That address belongs to (or is reserved for) another account.",
  "That address belongs to another account.",
  // src/server/auth/service.ts and src/server/staff.ts (operator scripts, staff roles)
  "Give a reason; it goes into the audit log.",
  "Say who is running this; it goes into the audit log.",
  "Unknown role.",
  "Enter a username.",
  "No member with that username.",
  "Only active members with a verified email can be appointed.",
  "Pass the email address of an existing account.",
  "An admin already exists. Admins manage staff roles in the moderation console (/moderation/staff).",
  "No account with that email. Sign up first, then run this again.",
  "That account is not active.",
  "That account has not verified its email yet.",
  // src/server/observability/client-errors.ts, src/app/api/client-errors/route.ts (the browser's error beacon)
  "Invalid error report.",
  "Send the report as JSON.",
]);

const APP_ERRORS = "ValidationError|UnauthenticatedError|ForbiddenError|NotFoundError|ConflictError|RateLimitError|EmailNotVerifiedError|PayloadTooLargeError|StepUpRequiredError";
/** The first argument of `new <AppError>(…)` when it is a string literal: "…" or a template without `${}`. */
const THROWN = new RegExp(`new (?:${APP_ERRORS})\\(\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|\`((?:[^\`\\\\$]|\\\\.)*)\`)`, "g");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return name === "generated" ? [] : sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

/** Every literal message an AppError is thrown with in src/server and src/app, with where it is. */
function thrownMessages(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of [...sourceFiles(path.join(ROOT, "src/server")), ...sourceFiles(path.join(ROOT, "src/app"))]) {
    for (const match of readFileSync(file, "utf8").matchAll(THROWN)) {
      const text = match[1] ?? match[2];
      if (text && !found.has(text)) found.set(text, path.relative(ROOT, file).replaceAll("\\", "/"));
    }
  }
  return found;
}

describe("every service error has a translation", () => {
  it("covers the default messages of src/server/errors.ts and runAction's fallback", () => {
    const defaults = [
      new ValidationError(), new UnauthenticatedError(), new ForbiddenError(), new NotFoundError(), new RateLimitError(),
      new EmailNotVerifiedError(), new PayloadTooLargeError(), new StepUpRequiredError(),
    ].map((e) => e.message);
    defaults.push("Something went wrong on our side. Please try again.");
    for (const locale of TRANSLATED) for (const text of defaults) expect(translated(locale, text), `${locale}: ${text}`).toBe(true);
  });

  it("covers every literal message thrown in src/server and src/app, except staff-only screens", () => {
    const found = thrownMessages();
    expect(found.size).toBeGreaterThan(100);
    for (const locale of TRANSLATED) {
      const missing = [...found].filter(([text]) => !STAFF_ONLY.has(text) && !translated(locale, text)).map(([text, file]) => `${file}: ${text}`);
      expect(missing, locale).toEqual([]);
    }
    // A staff-only entry that is no longer thrown anywhere is stale.
    expect([...STAFF_ONLY].filter((text) => !found.has(text))).toEqual([]);
  });

  it("covers the messages built from values (src/server/security/spam.ts, applications, opportunities)", () => {
    const built = [
      "Complete the check to continue.",
      "This project is no longer active, so its applications can't be updated.",
      "This organization is no longer active, so its applications can't be updated.",
      "Make the project public before publishing opportunities for it.",
      "Make the project public before publishing opportunities for it, or save this as a draft.",
      ...["publish 5 posts", "send 50 messages", "send 20 connection requests", "start 10 conversations with members who aren't connections"].map(
        (what) => `New and unverified accounts can only ${what} a day for now. Please try again tomorrow.`,
      ),
      ...["You", "New and unverified accounts"].flatMap((who) =>
        ["post", "comment", "message"].flatMap((noun) => [
          `${who} can include at most 3 links per ${noun}.`,
          `${who} can mention at most 3 members, organizations or projects per ${noun}.`,
        ]),
      ),
    ];
    for (const locale of TRANSLATED) for (const text of built) expect(translated(locale, text), `${locale}: ${text}`).toBe(true);
  });
});

describe("one wording per message", () => {
  const areas = Object.keys(SERVER_TEXT_AREAS);

  /** English text → the translations every table gives it, by table name. */
  function wordings(tables: TextTable[], names: string[]) {
    const out = new Map<string, Map<string, string>>();
    tables.forEach(({ from, to }, i) => {
      for (const [key, text] of Object.entries(from)) {
        const byTable = out.get(text) ?? new Map<string, string>();
        byTable.set(names[i] ?? String(i), to[key] ?? "");
        out.set(text, byTable);
      }
    });
    return out;
  }

  it("keeps the shared messages out of the area tables", () => {
    for (const locale of TRANSLATED) {
      const repeated = [...wordings(serverTextTables(locale).messages, areas)].filter(([, byTable]) => byTable.has("shared") && byTable.size > 1).map(([text]) => text);
      expect(repeated, locale).toEqual([]);
    }
  });

  it("gives a message two areas both produce the same translation, and a captured word one translation", () => {
    for (const locale of TRANSLATED) {
      const { messages, values } = serverTextTables(locale);
      for (const [text, byTable] of [...wordings(messages, areas), ...wordings(values, values.map((_, i) => `values${i}`))]) {
        expect(new Set(byTable.values()).size, `${locale}: ${text}`).toBe(1);
      }
    }
  });

  it("words the upload widget's copies of shared messages as the server does", () => {
    for (const locale of TRANSLATED) {
      for (const [key, text] of Object.entries(uiEn.imageUpload.errors)) {
        const server = localizeServerText(locale, text);
        if (server !== text) expect(uiMessages[locale].imageUpload.errors[key as keyof typeof uiEn.imageUpload.errors], `${locale}: ${text}`).toBe(server);
      }
    }
  });
});

describe("localizeServerText", () => {
  it("prefers an area's own sentence to a shared template, and fills shared templates with area labels", () => {
    expect(localizeServerText("pt-BR", "Comment is required")).toBe("O comentário é obrigatório");
    expect(localizeServerText("pt-BR", "Description is required")).toBe("Descrição: campo obrigatório");
    expect(localizeServerText("pt-BR", "Cross-site request blocked.")).toBe("Pedido de outro site bloqueado.");
  });

  it("translates a success toast and a failure alike, and leaves English results as they are", () => {
    expect(localizeActionState("pt-BR", { ok: true, message: "Posted.", at: 1 })).toEqual({ ok: true, message: "Publicado.", at: 1 });
    expect(localizeActionState("pt-BR", { ok: false, message: "Project not found.", fieldErrors: { name: "Name is required" } })).toEqual({
      ok: false,
      message: "Projeto não encontrado.",
      fieldErrors: { name: "Nome: campo obrigatório" },
    });
    const english = { ok: false as const, message: "Project not found." };
    expect(localizeActionState("en", english)).toBe(english);
  });
});
