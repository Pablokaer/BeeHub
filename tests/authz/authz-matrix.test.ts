/**
 * Table-driven authorization suite (QA-02): one test per cell of
 * docs/security/authz-matrix.md Â§1â€“Â§19, via the machine-readable copy in ./matrix.ts.
 *
 * - Plain cells (A, D, N, 401, R) are asserted against the real services, server
 *   actions, pages and route handlers, as every fixture account the subject stands for.
 * - "(UNV: X)" additionally asserts what an unverified account gets at the entry point.
 * - `A*`, `NE` and `UI` cells pin today's known-wrong behaviour and name their finding and
 *   issue. When a fix lands they fail: update the cell in the document and regenerate.
 * - Free-text cells are checked by the row's custom check.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { required } from "@/lib/invariant";

vi.mock("next/headers", async () => {
  const { cookieStore } = await import("./session-jar");
  // A same-site Origin, as a browser sends with every form post (setLocaleAction checks it with assertSameOrigin).
  return { cookies: async () => cookieStore, headers: async () => new Headers({ origin: new URL(process.env.APP_URL ?? "http://localhost:3000").origin }) };
});
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), connection: async () => {} }));
vi.mock("next/cache", () => ({ refresh: () => {}, revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));

import { resetDb } from "../helpers";
import { MATRIX } from "./matrix";
import { interpretCell } from "./cells";
import { findingLabel } from "./findings";
import { gateOutcome, resetSessions } from "./harness";
import { mkUser, type U } from "./world";
import { PROBES } from "./probes";

// Many cells act as the same staff accounts; keep the per-user rate limits out of the way.
process.env.RATE_LIMIT_MULTIPLIER = "1000";

let unverified: U;

beforeAll(async () => {
  await resetDb();
  resetSessions();
  unverified = await mkUser({ verified: false });
});

for (const row of MATRIX) {
  // Rows whose cells are all "—" (e.g. AUD-02) have nothing to assert.
  if (row.subjects.every((s) => interpretCell(required(row.cells[s], `${row.id} ${s}`)).kind === "na")) continue;
  describe(`${row.id} ${row.action}`, () => {
    const probe = PROBES[row.id] ?? {};
    for (const subject of row.subjects) {
      const raw = required(row.cells[subject], `${row.id} ${subject}`);
      const exp = interpretCell(raw);
      if (exp.kind === "na") continue;
      const pinned = exp.kind === "code" && (exp.known || exp.unv?.known);
      const title = `${subject}: ${raw}${pinned ? `  [pinned: ${findingLabel(row.findings)}]` : ""}`;

      it(title, async () => {
        const custom = probe.custom?.[subject];
        if (custom) return custom();
        if (exp.kind === "custom") throw new Error(`${row.id} ${subject}: free-text cell needs a custom check in tests/authz/probes`);

        if (exp.code === "401" || subject === "UNV") {
          if (!probe.gate) throw new Error(`${row.id}: no entry-point gate in tests/authz/probes`);
          const actor = subject === "UNV" ? unverified : null;
          expect(await gateOutcome(probe.gate, actor), `${row.id} ${subject} at the entry point`).toBe(exp.code);
        } else {
          if (!probe.run) throw new Error(`${row.id}: no run() in tests/authz/probes`);
          for (const key of probe.subjects?.[subject] ?? [subject]) {
            expect(await probe.run(key), `${row.id} ${subject} as ${key}`).toBe(exp.code);
          }
        }
        if (exp.unv) {
          if (!probe.gate) throw new Error(`${row.id}: no entry-point gate in tests/authz/probes`);
          expect(await gateOutcome(probe.gate, unverified), `${row.id} unverified account at the entry point`).toBe(exp.unv.code);
        }
      });
    }
  });
}
