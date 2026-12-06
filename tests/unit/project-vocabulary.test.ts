import { describe, expect, it } from "vitest";
import { MAX_TAG_LENGTH, tagSlug } from "@/lib/tags";
import { localizedGroups, TECH_GROUPS, TECH_QUICK_PICKS, TECH_VOCABULARY, TOPIC_GROUPS, TOPIC_QUICK_PICKS, TOPIC_VOCABULARY } from "@/lib/project-vocabulary";
import { projectsEn, projectsPtBR } from "@/lib/i18n/messages/projects";

describe("project technologies and topics vocabulary", () => {
  for (const [name, groups, all, quick, min] of [
    ["technologies", TECH_GROUPS, TECH_VOCABULARY, TECH_QUICK_PICKS, 350],
    ["topics", TOPIC_GROUPS, TOPIC_VOCABULARY, TOPIC_QUICK_PICKS, 140],
  ] as const) {
    it(`${name}: broad, grouped, valid tags with no duplicates after normalization`, () => {
      expect(all.length).toBeGreaterThanOrEqual(min);
      expect(groups.length).toBeGreaterThanOrEqual(8);
      const slugs = all.map(tagSlug);
      const dupes = slugs.filter((s, i) => slugs.indexOf(s) !== i);
      expect(dupes).toEqual([]);
      for (const item of all) {
        expect(tagSlug(item), item).not.toBe("");
        expect(item.length, item).toBeLessThanOrEqual(MAX_TAG_LENGTH);
      }
      for (const q of quick) expect(all).toContain(q);
    });
  }
});

describe("vocabulary group headings in each language (I18N-07, #243)", () => {
  const headings = [...TECH_GROUPS, ...TOPIC_GROUPS].map((g) => g.label);

  it("has a heading for every group and no others", () => {
    expect(Object.keys(projectsEn.labels.vocabularyGroups).sort()).toEqual([...headings].sort());
    expect(Object.keys(projectsPtBR.labels.vocabularyGroups).sort()).toEqual([...headings].sort());
    for (const h of headings) expect(projectsEn.labels.vocabularyGroups[h]).toBe(h);
  });

  it("translates the headings and keeps the tags themselves", () => {
    const pt = localizedGroups(TECH_GROUPS, projectsPtBR.labels.vocabularyGroups);
    expect(pt[0]?.label).toBe("Linguagens");
    expect(pt.map((g) => g.items)).toEqual(TECH_GROUPS.map((g) => g.items));
    expect(localizedGroups(TOPIC_GROUPS, projectsEn.labels.vocabularyGroups).map((g) => g.label)).toEqual(TOPIC_GROUPS.map((g) => g.label));
  });
});
