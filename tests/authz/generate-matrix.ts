/**
 * Regenerates tests/authz/matrix.ts from docs/security/authz-matrix.md.
 * Run after editing the document: `npx tsx tests/authz/generate-matrix.ts`.
 * tests/authz/matrix-sync.test.ts fails while the two disagree.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseMatrix } from "./parse-matrix";

const root = path.resolve(import.meta.dirname, "../..");
const rows = parseMatrix(readFileSync(path.join(root, "docs/security/authz-matrix.md"), "utf8"));

const body = rows.map((r) => `  ${JSON.stringify(r)},`).join("\n");
const out = `// Generated from docs/security/authz-matrix.md by tests/authz/generate-matrix.ts. Do not edit by hand:
// change the document and run \`npx tsx tests/authz/generate-matrix.ts\`.
import type { ParsedRow } from "./parse-matrix";

export type MatrixRow = ParsedRow;

export const MATRIX: MatrixRow[] = [
${body}
];
`;
writeFileSync(path.join(root, "tests/authz/matrix.ts"), out);
console.log(`Wrote ${rows.length} rows.`);
