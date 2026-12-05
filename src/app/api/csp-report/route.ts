import { receiveCspReport } from "@/server/csp-reports";
import { handleApi } from "@/server/http";

/**
 * Content Security Policy violation reports from browsers (`report-to csp` / `report-uri` in the page
 * policy, see src/lib/csp.ts). Public by design: rate-limited and size-bounded, it logs a scrubbed
 * summary and counts it. 204 on success. See src/server/csp-reports.ts.
 */
export async function POST(req: Request) {
  return handleApi(() => receiveCspReport(req));
}
