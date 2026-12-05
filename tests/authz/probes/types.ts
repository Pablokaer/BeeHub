import type { Gate, Outcome } from "../harness";

/** How the table-driven suite checks one matrix row. */
export type RowProbe = {
  /** Entry point whose auth gate the 401 and UNV cells describe. */
  gate?: Gate;
  /**
   * Outcome for one fixture account. `key` is ANON, MBR, a ladder key (OWN, OD_ADM, …),
   * MOD/ADMIN for staff, or the subject column itself when the row has no mapping.
   */
  run?: (key: string) => Promise<Outcome>;
  /** Fixture keys per subject column (e.g. P-ADM → direct ADMIN and delegated org roles). */
  subjects?: Record<string, string[]>;
  /** Checks for free-text cells, or to replace the generic check for one subject. */
  custom?: Record<string, () => Promise<void>>;
};

export type ProbeTable = Record<string, RowProbe>;

/** Applies section-wide subject mappings to every row that doesn't set its own. */
export function withSubjects(subjects: Record<string, string[]>, table: ProbeTable): ProbeTable {
  return Object.fromEntries(Object.entries(table).map(([id, p]) => [id, { ...p, subjects: { ...subjects, ...p.subjects } }]));
}

/** Combines the outcomes of several attempts that the matrix treats as one cell. */
export function same(outcomes: Outcome[]): Outcome {
  const first = outcomes[0];
  return first !== undefined && outcomes.every((o) => o === first) ? first : `mixed(${outcomes.join(",")})`;
}
