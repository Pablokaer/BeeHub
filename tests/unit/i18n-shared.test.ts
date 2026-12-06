import { describe, expect, it } from "vitest";
import { reportReasonLabels, projectStageLabels, projectCategoryLabels, orgTypeLabels, orgSizeLabels, memberRoleLabels } from "@/lib/constants";
import { uiEn, uiPtBR } from "@/lib/i18n/messages/ui";
import { projectsEn, projectsPtBR } from "@/lib/i18n/messages/projects";
import { noticesEn, noticesPtBR } from "@/lib/i18n/messages/notices";
import { formatterFor } from "@/lib/format";
import { fill } from "@/lib/i18n/text";

/** I18N-07 (#243): the shared components and enum labels left over from phase 2. */

describe("report dialog", () => {
  it("offers every report reason, in the shared order, in both languages", () => {
    expect(Object.entries(uiEn.report.reasons)).toEqual(Object.entries(reportReasonLabels));
    expect(Object.keys(uiPtBR.report.reasons)).toEqual(Object.keys(reportReasonLabels));
  });
});

describe("enum labels the shared cards read", () => {
  it("keep the English catalog identical to the shared labels", () => {
    for (const [mine, shared] of [
      [projectsEn.labels.projectStage, projectStageLabels],
      [projectsEn.labels.projectCategory, projectCategoryLabels],
      [projectsEn.labels.orgType, orgTypeLabels],
      [projectsEn.labels.orgSize, orgSizeLabels],
      [projectsEn.labels.memberRole, memberRoleLabels],
    ] as const) {
      expect(Object.entries(mine)).toEqual(Object.entries(shared));
    }
  });

  it("word the card badges per locale", () => {
    const pt = formatterFor("pt-BR");
    expect(pt.count(1, projectsPtBR.cards.openRoles)).toBe("1 vaga aberta");
    expect(pt.count(3, projectsPtBR.cards.members)).toBe("3 membros");
    expect(formatterFor("en").count(2, projectsEn.cards.openRoles)).toBe("2 open roles");
    expect(fill(projectsPtBR.cards.sizePeople, { size: projectsPtBR.labels.orgSize.S11_50 })).toContain("pessoas");
  });
});

describe("share images", () => {
  it("have their words in both languages", () => {
    expect(fill(projectsPtBR.shareCard.projectOf, { category: projectsPtBR.labels.projectCategory.WEB, organization: "Acme" })).toBe("Projeto · Desenvolvimento web · Acme");
    expect(fill(projectsEn.shareCard.opportunityOf, { owner: "Acme" })).toBe("Opportunity · Acme");
    expect(noticesPtBR.meta.tagline).not.toBe(noticesEn.meta.tagline);
  });
});
