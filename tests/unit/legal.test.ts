import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PrivacyPage from "@/app/(site)/privacy/page";
import TermsPage from "@/app/(site)/terms/page";
import {
  DRAFT_NOTICE,
  formatLegalDate,
  isPlaceholder,
  LEGAL_ENTITY,
  LEGAL_DOCUMENTS,
  LEGAL_REVIEWED,
  legalStatusNotice,
  PRIVACY_EFFECTIVE_DATE,
  PRIVACY_VERSION,
  TERMS_EFFECTIVE_DATE,
  TERMS_VERSION,
  unresolvedPlaceholders,
} from "@/lib/legal";

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("legal document versions", () => {
  it("exports a version and an ISO effective date for both texts", () => {
    for (const [version, date] of [[TERMS_VERSION, TERMS_EFFECTIVE_DATE], [PRIVACY_VERSION, PRIVACY_EFFECTIVE_DATE]] as const) {
      expect(version).toMatch(/\S/);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(date))).toBe(false);
    }
    expect(formatLegalDate("2026-12-03")).toBe("3 December 2026");
  });

  it.each([
    ["terms", TermsPage, LEGAL_DOCUMENTS.terms],
    ["privacy", PrivacyPage, LEGAL_DOCUMENTS.privacy],
  ] as const)("the %s page shows its version, effective date and the review status", (_, Page, meta) => {
    const html = renderToStaticMarkup(createElement(Page));
    expect(html).toContain(`Version ${meta.version}`);
    expect(html).toMatch(new RegExp(`datetime="${meta.effectiveDate}"`, "i"));
    expect(html.includes(DRAFT_NOTICE)).toBe(!LEGAL_REVIEWED);
  });

  it.each([
    ["terms", TermsPage],
    ["privacy", PrivacyPage],
  ] as const)("the %s page highlights unfilled placeholders while in draft", (_, Page) => {
    if (LEGAL_REVIEWED || !isPlaceholder(LEGAL_ENTITY.legalName)) return;
    const html = renderToStaticMarkup(createElement(Page));
    expect(html).toMatch(new RegExp(`<mark[^>]*>${escapeRegExp(LEGAL_ENTITY.legalName)}</mark>`));
  });
});

describe("draft flag", () => {
  it("shows the draft notice until the texts are reviewed", () => {
    expect(legalStatusNotice(false)).toBe(DRAFT_NOTICE);
    expect(legalStatusNotice(true)).toBeNull();
    expect(legalStatusNotice()).toBe(LEGAL_REVIEWED ? null : DRAFT_NOTICE);
  });

  it("can't be marked reviewed while placeholders remain", () => {
    if (LEGAL_REVIEWED) expect(unresolvedPlaceholders()).toEqual([]);
  });
});
