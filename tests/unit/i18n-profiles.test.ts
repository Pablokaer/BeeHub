import { describe, expect, it } from "vitest";
import { en } from "@/lib/i18n/messages/en";
import { ptBR } from "@/lib/i18n/messages/pt-BR";
import { profilesEn, profilesPtBR } from "@/lib/i18n/messages/profiles";
import { educationSchema, experienceSchema, fieldErrorsFrom, messageSchema, profileSchema } from "@/lib/validation";
import { EmailNotVerifiedError, ForbiddenError, NotFoundError, RateLimitError, UnauthenticatedError, ValidationError } from "@/server/errors";
import { localizeMessage, localizeState } from "@/server/profiles-i18n";
import { localizeServerText } from "@/lib/i18n/server-text";
import { noticesPtBR } from "@/lib/i18n/messages/notices";
import { availabilityLabels, collaborationLabels, experienceLabels, workModeLabels } from "@/lib/constants";

/** I18N-03 (#231): profiles, network, messages and analytics in Brazilian Portuguese. */

/** What a localized action of this area returns: runAction's shared step, then the area's table. */
const pt = (text: string) => localizeMessage(localizeServerText("pt-BR", text), "pt-BR");

describe("profiles catalog", () => {
  it("is wired into both catalogs (the parity test in i18n.test.ts covers its keys)", () => {
    expect(en.profiles).toBe(profilesEn);
    expect(ptBR.profiles).toBe(profilesPtBR);
  });

  it("keeps the English enum labels identical to the shared ones, in the same order", () => {
    for (const [mine, shared] of [
      [profilesEn.labels.availability, availabilityLabels],
      [profilesEn.labels.experience, experienceLabels],
      [profilesEn.labels.workMode, workModeLabels],
      [profilesEn.labels.collaboration, collaborationLabels],
    ] as const) {
      expect(Object.entries(mine)).toEqual(Object.entries(shared));
    }
  });

  it("has unique server messages, so each English text maps to one translation", () => {
    const texts = [profilesEn.server.toasts, profilesEn.server.errors, profilesEn.server.generic].flatMap((s) => Object.values(s));
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("matches the default messages of the shared errors", () => {
    const g = profilesEn.server.generic;
    expect(new ValidationError().message).toBe(g.checkFields);
    expect(new UnauthenticatedError().message).toBe(g.signIn);
    expect(new ForbiddenError().message).toBe(g.forbidden);
    expect(new NotFoundError().message).toBe(g.notFound);
    expect(new RateLimitError().message).toBe(g.rateLimited);
    expect(new EmailNotVerifiedError().message).toBe(g.verifyEmail);
  });
});

describe("server messages in the request's language", () => {
  it("translates exact messages, and leaves English and unknown text alone", () => {
    expect(pt("Profile saved.")).toBe("Perfil salvo.");
    expect(pt("You're already connected.")).toBe("Vocês já estão conectados.");
    // Shared messages keep the shared wording (runAction translates them first).
    expect(pt("Too many attempts. Please wait a moment and try again.")).toBe(noticesPtBR.serverText.rateLimited);
    expect(localizeMessage("Profile saved.", "en")).toBe("Profile saved.");
    expect(pt("Something nobody wrote down")).toBe("Something nobody wrote down");
  });

  it("translates messages with values, including the field name", () => {
    expect(pt("Name must be at least 2 characters")).toBe("Nome: use pelo menos 2 caracteres");
    expect(pt("Message is required")).toBe("Mensagem: campo obrigatório");
    expect(pt("Title must be at least 2 characters")).toBe("Título: use pelo menos 2 caracteres");
    expect(pt("Must be at most 120 characters")).toBe("Use no máximo 120 caracteres");
    expect(pt("Choose at most 30")).toBe("Escolha no máximo 30");
    expect(pt("New and unverified accounts can only send 50 messages a day for now. Please try again tomorrow.")).toBe(
      "Por enquanto, contas novas ou não verificadas só podem enviar 50 mensagens por dia. Tente de novo amanhã.",
    );
    expect(pt("You can include at most 10 links per message.")).toBe("Você pode incluir no máximo 10 links por mensagem.");
  });

  it("translates a failed result's message and field errors, and a success toast", () => {
    expect(localizeState({ ok: false, message: "You're already connected.", fieldErrors: { avatarArt: "Choose an avatar from the illustration catalog" } }, "pt-BR")).toEqual({
      ok: false,
      message: "Vocês já estão conectados.",
      fieldErrors: { avatarArt: "Escolha um avatar do catálogo de ilustrações" },
    });
    expect(localizeState({ ok: true, message: "Connection request sent.", at: 1 }, "pt-BR")).toEqual({ ok: true, message: "Pedido de conexão enviado.", at: 1 });
    expect(localizeState({ ok: true }, "pt-BR")).toEqual({ ok: true });
    expect(localizeState(null, "pt-BR")).toBeNull();
  });

  /** Every message the area's forms can produce has a translation (catches drift in src/lib/validation.ts). */
  it("knows every validation message of the profile, experience, education and message forms", () => {
    const errorsOf = (schema: { safeParse: (v: unknown) => { success: boolean; error?: unknown } }, input: unknown) => {
      const r = schema.safeParse(input);
      expect(r.success).toBe(false);
      return Object.values(fieldErrorsFrom(r.error as Parameters<typeof fieldErrorsFrom>[0]));
    };
    const messages = [
      ...errorsOf(profileSchema, { displayName: "A", headline: "x".repeat(121), skills: Array.from({ length: 31 }, (_, i) => `s${i}`), avatarArt: "nope", links: [{ label: "GitHub", url: "https://example.com/me" }] }),
      ...errorsOf(profileSchema, { displayName: "Ana", links: [{ label: "LinkedIn", url: "https://example.com/me" }], coverArt: "nope" }),
      ...errorsOf(profileSchema, { displayName: "Ana", links: [{ label: "Site", url: "javascript:alert(1)" }] }),
      ...errorsOf(profileSchema, { displayName: "Ana", links: [{ label: "", url: "" }] }),
      ...errorsOf(experienceSchema, { title: "", company: "", startDate: "" }),
      ...errorsOf(experienceSchema, { title: "Dev", company: "Acme", startDate: "2024-05-01", endDate: "2023-01-01" }),
      ...errorsOf(experienceSchema, { title: "Dev", company: "Acme", startDate: "2024-05-01", endDate: "not a date" }),
      ...errorsOf(educationSchema, { school: "", startYear: "2020", endYear: "2019" }),
      ...errorsOf(educationSchema, { school: "USP", startYear: "2020", endYear: "2019" }),
      ...errorsOf(messageSchema, { body: "" }),
    ];
    expect(messages.length).toBeGreaterThan(10);
    for (const message of messages) expect(pt(message), message).not.toBe(message);
  });
});
