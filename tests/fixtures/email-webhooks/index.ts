/**
 * Bounce and complaint webhook payloads, shaped like the providers' documented examples (addresses on
 * reserved `.test` domains). Used by the adapter unit tests and the endpoint integration tests.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export const webhookFixture = (name: string): string => readFileSync(path.join(import.meta.dirname, `${name}.json`), "utf8");
