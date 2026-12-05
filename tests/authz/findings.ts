/**
 * Tracking issue for each discrepancy (F-nn) in docs/security/authz-matrix.md §21.
 * Cells marked `A*`, `NE` or `UI` pin today's (known-wrong) behaviour; when a fix lands
 * the pinned test fails on purpose: update the matrix cell and regenerate tests/authz/matrix.ts.
 */
export const FINDING_ISSUES: Record<string, string> = {
  "F-01": "#51 follow-up (ORG-23)",
  "F-02": "#52",
  "F-03": "#20",
  "F-04": "SEC-14",
  "F-05": "#53",
  "F-06": "#53",
  "F-07": "#58",
  "F-08": "#53",
  "F-09": "#53",
  "F-10": "#53",
  "F-11": "#53",
  "F-12": "#25",
  "F-13": "#41",
  "F-14": "#58",
  "F-15": "#58",
  "F-16": "#59",
  "F-17": "#56",
  "F-18": "#53",
  "F-19": "UI only",
  "F-20": "#53",
  "F-21": "confirm intent",
  "F-22": "#58",
  "F-23": "#76",
  "F-24": "#58",
};

export function findingLabel(findings: string[]) {
  if (findings.length === 0) return "known discrepancy";
  return findings.map((f) => `${f} ${FINDING_ISSUES[f] ?? ""}`.trim()).join(", ");
}
