import { NextResponse, type NextRequest } from "next/server";
import { suggestMentions } from "@/server/handles";
import { handleApi } from "@/server/http";
import { requireViewer } from "@/server/auth/viewer";

/** @mention autocomplete across people, organizations and public projects (signed-in only). */
export async function GET(req: NextRequest) {
  return handleApi(async () => {
    const viewer = await requireViewer();
    const results = await suggestMentions(viewer.id, req.nextUrl.searchParams.get("q") ?? "");
    return NextResponse.json({ results }, { headers: { "Cache-Control": "private, no-store" } });
  });
}
