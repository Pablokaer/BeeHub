import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createSession } from "@/server/auth/service";
import { SESSION_COOKIE, startSession } from "@/server/auth/viewer";
import { getI18n, getLocale } from "@/server/i18n";
import { saveLocalePreference } from "@/server/locale-preference";
import { RATE_RULES } from "@/server/security/rate-limit";
import { setLocaleAction } from "@/app/actions/locale";
import { LOCALE_COOKIE } from "@/lib/i18n/locales";
import { notify } from "@/server/notifications";
import { renderNotificationText } from "@/server/notification-text";
import { createUser, resetDb } from "../helpers";

// A fake request: its cookies and headers, read through the `next/headers` mock.
const scope = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (scope.cookies.has(name) ? { name, value: scope.cookies.get(name) } : undefined),
    has: (name: string) => scope.cookies.has(name),
    set: (name: string, value: string) => void scope.cookies.set(name, value),
    delete: (name: string) => void scope.cookies.delete(name),
  }),
  headers: async () => new Headers(scope.headers),
}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));

const SITE = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;

function form(locale: string) {
  const fd = new FormData();
  fd.set("locale", locale);
  return fd;
}

async function signedIn(user: { id: string }) {
  scope.cookies.set(SESSION_COOKIE, (await createSession(user.id)).token);
}

const savedLocale = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id }, select: { locale: true } })).locale;

describe("interface language (I18N-01)", () => {
  beforeEach(async () => {
    scope.cookies.clear();
    scope.headers = { origin: SITE };
    await resetDb();
  });

  describe("setLocaleAction", () => {
    it("keeps a signed-out visitor's choice in the cookie only", async () => {
      expect(await setLocaleAction(null, form("pt-BR"))).toMatchObject({ ok: true });
      expect(scope.cookies.get(LOCALE_COOKIE)).toBe("pt-BR");
      expect(await db.user.count({ where: { locale: { not: null } } })).toBe(0);
    });

    it("saves a member's choice to their own account and to the cookie", async () => {
      const me = await createUser();
      const other = await createUser();
      await signedIn(me);
      expect(await setLocaleAction(null, form("pt-BR"))).toMatchObject({ ok: true });
      expect(await savedLocale(me.id)).toBe("pt-BR");
      expect(await savedLocale(other.id)).toBeNull();
      expect(scope.cookies.get(LOCALE_COOKIE)).toBe("pt-BR");
    });

    it("refuses cross-site posts and unsupported languages, changing nothing", async () => {
      const me = await createUser();
      await signedIn(me);
      scope.headers = { origin: "https://evil.example" };
      expect(await setLocaleAction(null, form("pt-BR"))).toMatchObject({ ok: false, message: "Cross-site request blocked." });
      scope.headers = {};
      expect(await setLocaleAction(null, form("pt-BR"))).toMatchObject({ ok: false });
      scope.headers = { origin: SITE };
      expect(await setLocaleAction(null, form("fr"))).toMatchObject({ ok: false });
      expect(scope.cookies.has(LOCALE_COOKIE)).toBe(false);
      expect(await savedLocale(me.id)).toBeNull();
    });
  });

  describe("saveLocalePreference", () => {
    it("validates the locale and is rate-limited per member", async () => {
      const me = await createUser();
      await expect(saveLocalePreference(me, "xx")).rejects.toMatchObject({ code: "VALIDATION" });
      for (let i = 0; i < RATE_RULES.localeUpdate.limit; i++) await saveLocalePreference(me, i % 2 ? "en" : "pt-BR");
      await expect(saveLocalePreference(me, "pt-BR")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    });
  });

  describe("getLocale", () => {
    it("prefers the saved preference, then the cookie, then Accept-Language, then English", async () => {
      expect(await getLocale()).toBe("en");
      scope.headers = { "accept-language": "fr-FR, pt-BR;q=0.8, en;q=0.5" };
      expect(await getLocale()).toBe("pt-BR");
      scope.cookies.set(LOCALE_COOKIE, "en");
      expect(await getLocale()).toBe("en");
      scope.cookies.set(LOCALE_COOKIE, "klingon");
      expect(await getLocale()).toBe("pt-BR");

      const me = await createUser();
      await db.user.update({ where: { id: me.id }, data: { locale: "pt-BR" } });
      await signedIn(me);
      scope.cookies.set(LOCALE_COOKIE, "en");
      scope.headers = { "accept-language": "en-US" };
      expect(await getLocale()).toBe("pt-BR");
      const { t, fmt } = await getI18n();
      expect(t.auth.login.heading).toBe("Que bom ver você de novo");
      expect(fmt.date(new Date("2026-03-09T12:00:00Z"))).toBe("9 de mar. de 2026");
    });
  });

  it("restores the saved language in the browser at sign-in", async () => {
    const me = await createUser();
    await startSession(me.id);
    expect(scope.cookies.has(LOCALE_COOKIE)).toBe(false);
    await db.user.update({ where: { id: me.id }, data: { locale: "pt-BR" } });
    await startSession(me.id);
    expect(scope.cookies.get(LOCALE_COOKIE)).toBe("pt-BR");
  });

  describe("adopting the browser's language at sign-in (I18N-07, #243)", () => {
    it("saves the cookie's language for a member who has none, so later notifications use it", async () => {
      const me = await createUser();
      const actor = await createUser();
      scope.cookies.set(LOCALE_COOKIE, "pt-BR");
      await startSession(me.id);
      expect(await savedLocale(me.id)).toBe("pt-BR");
      expect(await savedLocale(actor.id)).toBeNull();
      await notify({ userId: me.id, type: "POST_LIKE", actorId: actor.id, href: "/feed", text: { key: "like", values: { name: "Ana" } } });
      const n = await db.notification.findFirstOrThrow({ where: { userId: me.id } });
      expect(n.text).toBe(renderNotificationText({ key: "like", values: { name: "Ana" } }, "pt-BR"));
    });

    it("falls back to a supported Accept-Language, and saves nothing without either", async () => {
      const fromHeader = await createUser();
      scope.headers = { origin: SITE, "accept-language": "fr-FR, pt;q=0.8" };
      await startSession(fromHeader.id);
      expect(await savedLocale(fromHeader.id)).toBe("pt-BR");

      const silent = await createUser();
      scope.cookies.clear();
      scope.headers = { origin: SITE, "accept-language": "fr-FR, de" };
      await startSession(silent.id);
      expect(await savedLocale(silent.id)).toBeNull();
    });

    it("never overwrites a saved language", async () => {
      const me = await createUser();
      await db.user.update({ where: { id: me.id }, data: { locale: "en" } });
      scope.cookies.set(LOCALE_COOKIE, "pt-BR");
      await startSession(me.id);
      expect(await savedLocale(me.id)).toBe("en");
      // The saved language also wins in this browser.
      expect(scope.cookies.get(LOCALE_COOKIE)).toBe("en");
    });

    it("is a createSession option that only fills an unset language", async () => {
      const me = await createUser();
      expect((await createSession(me.id, {}, { adoptLocale: "pt-BR" })).locale).toBe("pt-BR");
      expect((await createSession(me.id, {}, { adoptLocale: "en" })).locale).toBe("pt-BR");
      expect(await savedLocale(me.id)).toBe("pt-BR");
    });
  });
});
