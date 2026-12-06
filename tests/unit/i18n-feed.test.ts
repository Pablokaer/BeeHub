import { describe, expect, it } from "vitest";
import { commentSchema, fieldErrorsFrom, postSchema } from "@/lib/validation";
import { formatterFor } from "@/lib/format";
import { localizeFieldErrors, localizeMessage } from "@/lib/i18n/localize";
import { feedEn, feedPtBR } from "@/lib/i18n/messages/feed";
import { uiEn, uiMessages, uiPtBR } from "@/lib/i18n/messages/ui";
import { en } from "@/lib/i18n/messages/en";
import { ptBR } from "@/lib/i18n/messages/pt-BR";
import { recipientLocale, renderNotificationText } from "@/server/notification-text";

/** Every leaf path of a catalog, with arrays by index. */
function leaves(node: unknown, path = ""): Map<string, string> {
  const out = new Map<string, string>();
  if (typeof node === "string") out.set(path, node);
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) for (const [p, v] of leaves(value, path ? `${path}.${key}` : key)) out.set(p, v);
  }
  return out;
}
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}|#/g)].map((m) => m[1] ?? "#").sort();

describe("I18N-02 catalogs (#230)", () => {
  it("wire the feed module into both main catalogs (covered by the catalog parity test)", () => {
    expect(en.feed).toBe(feedEn);
    expect(ptBR.feed).toBe(feedPtBR);
  });

  it("keep the shared UI catalog in step: same keys and placeholders, every string translated", () => {
    const english = leaves(uiEn);
    const portuguese = leaves(uiPtBR);
    expect([...portuguese.keys()].sort()).toEqual([...english.keys()].sort());
    for (const [path, text] of english) {
      expect(placeholders(portuguese.get(path) ?? ""), path).toEqual(placeholders(text));
      expect(portuguese.get(path), path).not.toBe(text);
    }
    expect(uiMessages["pt-BR"]).toBe(uiPtBR);
  });
});

describe("localizeMessage", () => {
  const from = feedEn.server;
  const to = feedPtBR.server;

  it("translates exact messages and leaves unknown text alone", () => {
    expect(localizeMessage("Posted.", from, to)).toBe("Publicado.");
    expect(localizeMessage("Post not found.", from, to)).toBe("Publicação não encontrada.");
    expect(localizeMessage("You need to sign in to do that.", from, to)).toBe("Você precisa entrar para fazer isso.");
    expect(localizeMessage("Some member's own words", from, to)).toBe("Some member's own words");
    expect(localizeMessage("Posted.", from, from)).toBe("Posted.");
  });

  it("fills templates with the values captured from the English message", () => {
    // As src/server/security/spam.ts words them.
    expect(localizeMessage("You can include at most 5 links per post.", from, to)).toBe("Você pode incluir no máximo 5 links por publicação.");
    expect(localizeMessage("New and unverified accounts can mention at most 3 members, organizations or projects per comment.", from, to)).toBe(
      "Contas novas e não confirmadas podem mencionar no máximo 3 membros, organizações ou projetos por comentário.",
    );
    expect(localizeMessage("New and unverified accounts can only publish 5 posts a day for now. Please try again tomorrow.", from, to)).toContain("só 5 vezes por dia");
    // The image uploader's errors, read in the browser.
    expect(localizeMessage("Images must be smaller than 8 MB.", uiEn.imageUpload.errors, uiPtBR.imageUpload.errors)).toBe("As imagens devem ter menos de 8 MB.");
  });

  it("translates the post and comment schemas' field messages", () => {
    const long = postSchema.safeParse({ body: "x".repeat(3001) });
    const empty = postSchema.safeParse({ body: "" });
    const comment = commentSchema.safeParse({ postId: "p1", body: "   " });
    expect(long.success || empty.success || comment.success).toBe(false);
    if (long.success || empty.success || comment.success) return;
    expect(localizeFieldErrors(fieldErrorsFrom(long.error), from, to)).toMatchObject({ body: "As publicações podem ter no máximo 3.000 caracteres" });
    expect(localizeFieldErrors(fieldErrorsFrom(empty.error), from, to)).toMatchObject({ body: "Escreva algo ou adicione uma imagem" });
    expect(localizeFieldErrors(fieldErrorsFrom(comment.error), from, to)).toMatchObject({ body: "O comentário é obrigatório" });
  });
});

describe("notification texts", () => {
  it("are written in the recipient's saved language, English without one", () => {
    expect(recipientLocale("pt-BR")).toBe("pt-BR");
    expect(recipientLocale(null)).toBe("en");
    expect(recipientLocale("xx")).toBe("en");
    expect(renderNotificationText({ key: "like", values: { name: "Ana" } }, "en")).toBe("Ana liked your post.");
    expect(renderNotificationText({ key: "like", values: { name: "Ana" } }, "pt-BR")).toBe("Ana curtiu sua publicação.");
    expect(renderNotificationText({ key: "comment", values: { name: "Ana", excerpt: "Olá!" } }, "pt-BR")).toBe("Ana comentou: “Olá!”");
  });

  it("use the stand-in of a missing name, and keep fixed texts as they are", () => {
    expect(renderNotificationText({ key: "like", values: { name: null } }, "en")).toBe("Someone liked your post.");
    expect(renderNotificationText({ key: "entityUpdate", values: {} }, "pt-BR")).toBe("Uma página que você segue publicou uma novidade.");
    expect(renderNotificationText({ key: "partnershipAccepted", values: { partner: "Colmeia Lab" } }, "pt-BR")).toBe("Colmeia Lab aceitou a parceria com sua equipe.");
    expect(renderNotificationText("A moderator removed your post.", "pt-BR")).toBe("A moderator removed your post.");
  });
});

describe("pt-BR formatting on the feed", () => {
  it("counts comments, teammates and results with Portuguese plurals and separators", () => {
    const pt = formatterFor("pt-BR");
    expect(pt.count(1, feedPtBR.actions.viewComments)).toBe("Ver 1 comentário");
    expect(pt.count(1200, feedPtBR.actions.viewComments)).toBe("Ver os 1.200 comentários");
    expect(pt.count(3, feedPtBR.rail.newTeammates)).toBe("+3 integrantes");
    expect(pt.count(2, feedPtBR.discover.results.some)).toBe("2 resultados");
  });
});
