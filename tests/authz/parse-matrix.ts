/**
 * Parses the row tables of docs/security/authz-matrix.md (§1–§19) into plain data.
 * Used by the generator (tests/authz/generate-matrix.ts) and by the sync test that keeps
 * tests/authz/matrix.ts identical to the document.
 */
export type ParsedRow = {
  id: string;
  section: string;
  action: string;
  /** Subject column headers, in document order. */
  subjects: string[];
  /** Raw cell text per subject, exactly as written in the document. */
  cells: Record<string, string>;
  enforcedAt: string;
  /** Discrepancy ids (F-nn) referenced anywhere in the row. */
  findings: string[];
};

const ROW_ID = /^[A-Z]+-\d{2}$/;

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}

export function parseMatrix(markdown: string): ParsedRow[] {
  const rows: ParsedRow[] = [];
  let section = "";
  let header: string[] | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const h = /^##+\s+(\d+[a-z]?\..*)$/.exec(line);
    if (h) {
      section = (h[1] ?? "").trim();
      header = null;
      continue;
    }
    // Stop at the cross-surface rules (§20): they have no row ids.
    if (/^## 20\./.test(line)) break;
    if (!line.startsWith("|")) {
      header = null;
      continue;
    }
    const cols = splitRow(line);
    const id = cols[0] ?? "";
    if (id === "ID") {
      header = cols;
      continue;
    }
    if (!header || !ROW_ID.test(id)) continue;
    if (cols.length !== header.length) throw new Error(`${id}: ${cols.length} columns, header has ${header.length}`);
    const subjects = header.slice(2, -1);
    const cells: Record<string, string> = {};
    subjects.forEach((s, i) => (cells[s] = cols[i + 2] ?? ""));
    rows.push({
      id,
      section,
      action: cols[1] ?? "",
      subjects,
      cells,
      enforcedAt: cols[cols.length - 1] ?? "",
      findings: [...new Set(line.match(/F-\d{2}/g) ?? [])].sort(),
    });
  }
  return rows;
}
