import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { db } from "@/server/db";
import { requestPasswordReset } from "@/server/auth/service";
import { moderationNotice } from "@/server/moderation";
import { queueNotificationDigests } from "@/server/notification-email";
import { verifyEmailAction } from "@/app/actions/auth";
import { unsubscribeAction } from "@/app/actions/email";
import { FLASH_COOKIE, setFlash } from "@/server/action-utils";
import { createUser, drainJobs, resetDb } from "../helpers";

const SITE = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;

function tokenForm(token: string) {
  const fd = new FormData();
  fd.set("token", token);
  return fd;
}

async function speaking(locale: "pt-BR" | null) {
  const user = await createUser();
  if (locale) await db.user.update({ where: { id: user.id }, data: { locale } });
  return user;
}

const lastEmail = (userId: string, kind: string) => db.emailOutbox.findFirstOrThrow({ where: { userId, kind }, orderBy: { createdAt: "desc" } });

describe("emails and notices in the recipient's language (I18N-05)", () => {
  beforeEach(async () => {
    scope.cookies.clear();
    scope.headers = { origin: SITE };
    await resetDb();
  });

  it("sends a transactional email in the saved language, and in English without one", async () => {
    const pt = await speaking("pt-BR");
    const en = await speaking(null);
    await requestPasswordReset(pt.email, { ip: "198.51.100.1" });
    await requestPasswordReset(en.email, { ip: "198.51.100.2" });
    await drainJobs();

    const ptMail = await lastEmail(pt.id, "password-reset");
    expect(ptMail.subject).toBe("Redefina sua senha do BeeHub");
    expect(ptMail.text).toMatch(/^Olá, /);
    expect(ptMail.text).toContain("/reset-password?token=");
    const enMail = await lastEmail(en.id, "password-reset");
    expect(enMail.subject).toBe("Reset your BeeHub password");
    expect(enMail.text).toMatch(/^Hi /);
  });

  it("writes the digest frame and its category names in the saved language", async () => {
    const pt = await speaking("pt-BR");
    await db.notification.createMany({
      data: [1, 2].map((i) => ({ userId: pt.id, type: "CONNECTION_REQUEST" as const, href: "/network/requests", text: `Update ${i}`, emailStatus: "QUEUED" as const })),
    });
    await queueNotificationDigests();
    await drainJobs();

    const mail = await lastEmail(pt.id, "notification-digest");
    expect(mail.subject).toBe("2 novidades no BeeHub");
    expect(mail.text).toContain("Pedidos de conexão: ");
    expect(mail.text).toContain("Cancele todos os e-mails de notificação: ");
  });

  it("writes moderation notices in the member's saved language", async () => {
    const pt = await speaking("pt-BR");
    const en = await speaking(null);
    for (const u of [pt, en]) await moderationNotice(u.id, (n) => n.moderation.reinstated, "/feed");

    const text = async (userId: string) => (await db.notification.findFirstOrThrow({ where: { userId, type: "MODERATION_NOTICE" } })).text;
    expect(await text(pt.id)).toBe("Sua conta foi reativada após uma revisão da moderação.");
    expect(await text(en.id)).toBe("Your account was reinstated after a moderation review.");
  });
});

describe("server text in the request's language (I18N-05)", () => {
  beforeEach(async () => {
    scope.cookies.clear();
    scope.headers = { origin: SITE };
    await resetDb();
  });

  it("translates service errors a Portuguese visitor sees, and leaves English requests alone", async () => {
    const badToken = "x".repeat(40);
    scope.headers = { origin: SITE, "accept-language": "pt-BR,pt;q=0.9" };
    expect(await verifyEmailAction(null, tokenForm(badToken))).toMatchObject({ ok: false, message: "Este link de confirmação é inválido ou expirou." });
    expect(await unsubscribeAction(null, tokenForm(badToken))).toMatchObject({
      ok: false,
      message: "Este link de cancelamento é inválido ou expirou. Entre para mudar suas configurações de e-mail.",
    });

    scope.headers = { origin: SITE, "accept-language": "en-US" };
    expect(await verifyEmailAction(null, tokenForm(badToken))).toMatchObject({ ok: false, message: "This verification link is invalid or has expired." });
  });

  it("translates flash messages through the same table", async () => {
    scope.cookies.set("locale", "pt-BR");
    await setFlash("Your appeal was sent. Another moderator will review it.");
    expect(JSON.parse(scope.cookies.get(FLASH_COOKIE) ?? "{}")).toMatchObject({ message: "Seu recurso foi enviado. Outra pessoa da moderação vai analisá-lo." });
  });
});
