/**
 * Interprets the raw text of a matrix cell (see docs/security/authz-matrix.md §0) as an
 * expected outcome. Free-text cells ("if `searchable`", "own scope", …) can't be reduced
 * to a code: their row probe must provide a custom check for that subject.
 */
export type Code = "A" | "D" | "N" | "401" | "V" | "R";

export type Expectation =
  | { kind: "na" }
  | { kind: "custom" }
  | {
      kind: "code";
      code: Code;
      /** `A*`, `NE` or `UI`: today's behaviour is a known discrepancy (pinned, linked to its finding). */
      known: boolean;
      /** "(UNV: X)": what an unverified account gets at the action's auth gate. */
      unv?: { code: Code; known: boolean };
    };

const LEAD = /^(401|A\*|A|D|N|V|R|UI|NE)(?=$|[\s(;/,])/;
// Wording right after the code that makes the cell conditional ("A only if …", "D unless …",
// "A* when …") or approximate ("mostly"): it needs a custom check.
const CONDITIONAL = /^\S+ (only if|unless|when)\b|\bmostly\b/;

export function toCode(token: string): Code {
  if (token === "A*" || token === "NE" || token === "UI") return "A";
  return token as Code;
}

export function interpretCell(raw: string): Expectation {
  const text = raw.trim();
  if (text.startsWith("—")) return { kind: "na" };
  const m = LEAD.exec(text);
  if (!m || CONDITIONAL.test(text)) return { kind: "custom" };
  const token = m[1] ?? "";
  const rest = text.slice(token.length).replace(/UNV: (A\*|A|V)/, "");
  const known = token === "A*" || token === "NE" || token === "UI" || /A\*|\bNE\b|F-\d{2}/.test(rest);
  const u = /UNV: (A\*|A|V)/.exec(text);
  return {
    kind: "code",
    code: toCode(token),
    known,
    ...(u?.[1] ? { unv: { code: toCode(u[1]), known: u[1] === "A*" } } : {}),
  };
}
