import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { projectsEn, projectsPtBR } from "@/lib/i18n/messages/projects";
import { en } from "@/lib/i18n/messages/en";
import { ptBR } from "@/lib/i18n/messages/pt-BR";
import { localizeActionState, localizeServerText, translateActionState, translateServerText } from "@/lib/i18n/server-text";
import { noticesPtBR } from "@/lib/i18n/messages/notices";
import { applicationSchema, fieldErrorsFrom, inviteSchema, opportunitySchema, organizationSchema, partnershipRequestSchema, projectSchema } from "@/lib/validation";
import { ConflictError, EmailNotVerifiedError, ForbiddenError, NotFoundError, RateLimitError, UnauthenticatedError, ValidationError } from "@/server/errors";
import { InviteForm } from "@/components/team-controls";

const toPt = (text: string) => localizeServerText("pt-BR", text);

describe("projects catalog (I18N-04)", () => {
  it("is mounted in both catalogs, so the shared parity test covers it", () => {
    expect(en.projects).toBe(projectsEn);
    expect(ptBR.projects).toBe(projectsPtBR);
  });

  it("labels every enum value in both languages, in the same order", () => {
    for (const [group, labels] of Object.entries(projectsEn.labels)) {
      expect(Object.keys(projectsPtBR.labels[group as keyof typeof projectsEn.labels]), group).toEqual(Object.keys(labels));
    }
  });
});

describe("translateServerText", () => {
  const messages = { from: { a: "Project not found.", b: "{label} is required", c: "From {from} to {to}." }, to: { a: "Projeto não encontrado.", b: "Preencha o campo {label}", c: "De {from} para {to}." } };
  const values = [{ from: { name: "Name", open: "open" }, to: { name: "Nome", open: "aberta" } }];

  it("translates exact text and templates, translating known captured values", () => {
    expect(translateServerText("Project not found.", messages)).toBe("Projeto não encontrado.");
    expect(translateServerText("Name is required", messages, values)).toBe("Preencha o campo Nome");
    expect(translateServerText("Tagline is required", messages, values)).toBe("Preencha o campo Tagline");
    expect(translateServerText("From draft to open.", messages, values)).toBe("De draft para aberta.");
  });

  it("leaves unknown text alone, and doesn't treat regex characters in a template as patterns", () => {
    expect(translateServerText("Something else.", messages)).toBe("Something else.");
    expect(translateServerText("Project not foundX", messages)).toBe("Project not foundX");
  });

  it("translates a failed action's message and field errors, never a success", () => {
    expect(translateActionState({ ok: false, message: "Project not found.", fieldErrors: { name: "Name is required" } }, messages, values)).toEqual({
      ok: false,
      message: "Projeto não encontrado.",
      fieldErrors: { name: "Preencha o campo Nome" },
    });
    expect(translateActionState({ ok: true, message: "Project not found." }, messages)).toEqual({ ok: true, message: "Project not found." });
    expect(translateActionState(null, messages)).toBeNull();
  });
});

describe("server text of the projects area in pt-BR", () => {
  it("keeps English results unchanged", () => {
    const state = { ok: false as const, message: "Project not found." };
    expect(localizeActionState("en", state)).toBe(state);
  });

  it("translates the default error messages", () => {
    for (const e of [new ValidationError(), new UnauthenticatedError(), new ForbiddenError(), new NotFoundError(), new RateLimitError(), new EmailNotVerifiedError(), new ConflictError("You're already partners.")]) {
      expect(toPt(e.message), e.message).not.toBe(e.message);
    }
    expect(toPt("Something went wrong on our side. Please try again.")).toBe(noticesPtBR.serverText.internal);
  });

  it("translates every literal message thrown by the area's services and actions", () => {
    const files = ["src/server/projects.ts", "src/server/organizations.ts", "src/server/invitations.ts", "src/server/partnerships.ts", "src/server/opportunities.ts", "src/server/applications.ts", "src/app/actions/teams.ts", "src/app/actions/opportunities.ts"];
    const found: string[] = [];
    for (const file of files) {
      const source = readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8");
      for (const line of source.split("\n").filter((l) => /throw new \w+Error\(/.test(l))) {
        for (const [, text] of line.matchAll(/"([A-Z][a-z'][^"]{2,})"/g)) if (text) found.push(text);
      }
    }
    expect(found.length).toBeGreaterThan(50);
    const untranslated = [...new Set(found)].filter((text) => toPt(text) === text);
    expect(untranslated).toEqual([]);
  });

  it("translates the messages built from values (statuses, labels)", () => {
    expect(toPt("This opportunity can't be moved from draft to filled.")).toBe("Esta oportunidade não pode passar de rascunho para preenchida.");
    expect(toPt("An application that is “Accepted” can't be changed to “In review”.")).toBe("Uma candidatura “Aceita” não pode passar para “Em análise”.");
    expect(toPt("Make the project public before publishing opportunities for it, or save this as a draft.")).toBe(projectsPtBR.server.messages.makeProjectPublicOrDraft);
  });

  it("translates the validation messages of the area's forms", () => {
    const cases: [{ safeParse: (v: unknown) => { success: boolean; error?: unknown } }, unknown][] = [
      [projectSchema, { name: "x", slug: "a--b", summary: "short", category: "WEB", stage: "IDEA", visibility: "PUBLIC", websiteUrl: "ftp://x", description: "d".repeat(10001), tech: Array(21).fill("ts") }],
      [organizationSchema, { name: "", slug: "A", type: "COMPANY", website: "nope" }],
      [opportunitySchema, { owner: "nobody", position: "not-a-position", title: "abc", description: "too short", collaborationType: "PAID", workMode: "REMOTE", deadline: "not a date", skills: [] }],
      [applicationSchema, { opportunityId: "o1", message: "hi" }],
      [inviteSchema, { username: "", role: "OWNER" }],
      [partnershipRequestSchema, { from: "x", targetType: "project", targetId: "p1", message: "m".repeat(1001) }],
    ];
    const messages = new Set<string>();
    for (const [schema, input] of cases) {
      const result = schema.safeParse(input);
      expect(result.success).toBe(false);
      for (const text of Object.values(fieldErrorsFrom(result.error as Parameters<typeof fieldErrorsFrom>[0]))) messages.add(text);
    }
    expect(messages.size).toBeGreaterThan(12);
    const untranslated = [...messages].filter((text) => {
      const state = localizeActionState("pt-BR", { ok: false, message: "", fieldErrors: { f: text } });
      return !state || state.ok || state.fieldErrors?.f === text;
    });
    expect(untranslated).toEqual([]);
    // The shared wording (notices.serverText), with the area's field label translated (I18N-06).
    expect(toPt("Summary must be at least 10 characters")).toBe("Resumo: use pelo menos 10 caracteres");
  });
});

describe("pt-BR rendering", () => {
  it("renders the team invite form with Portuguese labels and roles", () => {
    const c = projectsPtBR.common;
    const html = renderToStaticMarkup(
      createElement(InviteForm, {
        action: async () => null,
        entityField: { name: "projectId", value: "p1" },
        actorRole: "OWNER",
        roleLabels: projectsPtBR.labels.memberRole,
        t: { ...projectsPtBR.teamControls, role: c.role, title: c.title, save: c.save },
      }),
    );
    expect(html).toContain("Nome de usuário");
    expect(html).toContain("Enviar convite");
    expect(html).toContain("Administrador(a)");
    expect(html).toContain('placeholder="nome-de-usuario"');
    expect(html).not.toContain("Send invite");
    expect(html).not.toContain(">Owner<");
  });
});
