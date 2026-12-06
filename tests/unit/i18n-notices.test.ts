import { describe, expect, it } from "vitest";
import { noticesEn, noticesFor, noticesPtBR } from "@/lib/i18n/messages/notices";
import { localizeFieldErrors, localizeServerText } from "@/lib/i18n/server-text";
import { accountDeletionTemplate, accountRecoveredTemplate, emailLocale, notificationDigestTemplate, verifyEmailTemplate } from "@/server/mail/templates";

describe("server text in Portuguese (I18N-05)", () => {
  const pt = (text: string) => localizeServerText("pt-BR", text);

  it("translates whole messages and leaves English requests untouched", () => {
    expect(pt("Incorrect email or password.")).toBe("E-mail ou senha incorretos.");
    expect(pt("Too many attempts. Please wait a moment and try again.")).toBe("Muitas tentativas. Espere um pouco e tente de novo.");
    expect(localizeServerText("en", "Incorrect email or password.")).toBe("Incorrect email or password.");
  });

  it("carries values over, translating known field labels", () => {
    expect(pt("Your message must be at least 20 characters")).toBe("Sua mensagem: use pelo menos 20 caracteres");
    expect(pt("Name is required")).toBe("Nome: campo obrigatório");
    expect(pt("Bio must be at most 300 characters")).toBe("Bio: use no máximo 300 caracteres");
    expect(pt("Must be at most 500 characters")).toBe("Use no máximo 500 caracteres");
    expect(pt("This account has been suspended. Contact support at help@example.test if you think this is a mistake.")).toBe(
      "Esta conta foi suspensa. Fale com o suporte em help@example.test se você acha que foi um engano.",
    );
  });

  it("passes unknown and already translated text through", () => {
    expect(pt("Some brand-new error.")).toBe("Some brand-new error.");
    expect(pt("Confira os campos destacados.")).toBe("Confira os campos destacados.");
    expect(pt("")).toBe("");
  });

  it("translates field errors", () => {
    expect(localizeFieldErrors("pt-BR", { email: "Enter a valid email address", confirm: "Passwords don't match" })).toEqual({
      email: "Digite um endereço de e-mail válido",
      confirm: "As senhas não são iguais",
    });
  });

  it("has an entry for each English text only once", () => {
    const texts = Object.values(noticesEn.serverText);
    expect(new Set(texts).size).toBe(texts.length);
  });
});

describe("notices for a saved language", () => {
  it("falls back to English for an unset or unknown language", () => {
    expect(noticesFor("pt-BR")).toBe(noticesPtBR);
    expect(noticesFor(null)).toBe(noticesEn);
    expect(noticesFor("fr")).toBe(noticesEn);
    expect(emailLocale("pt-BR")).toBe("pt-BR");
    expect(emailLocale(undefined)).toBe("en");
  });
});

describe("emails in Portuguese", () => {
  it("renders a transactional email with its link", () => {
    const mail = verifyEmailTemplate("Ana", "tok_123", "pt-BR");
    expect(mail.subject).toBe("Confirme seu e-mail no BeeHub");
    expect(mail.text).toContain("Olá, Ana,");
    expect(mail.text).toContain(mail.link);
    expect(verifyEmailTemplate("Ana", "tok_123").subject).toBe("Confirm your email for BeeHub");
  });

  it("formats the deletion date in the recipient's language", () => {
    const at = new Date("2026-03-09T15:30:00Z");
    expect(accountDeletionTemplate("Ana", "t", at, "pt-BR").text).toContain("9 de março de 2026");
    expect(accountDeletionTemplate("Ana", "t", at).text).toContain("9 March 2026");
  });

  it("lists what a recovery changed", () => {
    const text = accountRecoveredTemplate("Ana", { addressRemoved: true, twoFactorOff: true }, "pt-BR").text;
    expect(text).toContain("todas as sessões foram encerradas e a senha foi apagada; a verificação em duas etapas");
    expect(text).toContain("O novo endereço da conta recebeu um link");
  });

  it("pluralizes the digest subject and names categories in the recipient's language", () => {
    const unsubscribe = { all: "https://x.test/u/all", categories: [{ type: "NEW_FOLLOWER" as const, url: "https://x.test/u/f" }] };
    const one = notificationDigestTemplate("Ana", [{ text: "Bia seguiu você", href: "/u/bia" }], unsubscribe, "pt-BR");
    expect(one.subject).toBe("1 novidade no BeeHub");
    expect(one.text).toMatch(/^Olá, Ana,/);
    const many = notificationDigestTemplate("Ana", Array.from({ length: 3 }, () => ({ text: "x", href: "/" })), unsubscribe);
    expect(many.subject).toBe("3 new updates on BeeHub");
    expect(many.text).toContain("New followers: https://x.test/u/f");
  });
});
