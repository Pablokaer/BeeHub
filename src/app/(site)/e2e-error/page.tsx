import { ForcedErrorPage, forcedErrorMetadata } from "@/components/forced-error";

export const metadata = forcedErrorMetadata;

/** Test-only: renders a server error inside this route group's layout (404 unless E2E_ERROR_ROUTES=1). */
export default function Page() {
  return <ForcedErrorPage />;
}
