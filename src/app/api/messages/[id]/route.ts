import { NextResponse, type NextRequest } from "next/server";
import { handleApi } from "@/server/http";
import { requireViewer } from "@/server/auth/viewer";
import { messagesSince } from "@/server/messaging";
import { parseMessageCursor } from "@/lib/message-cursor";

/**
 * Polling fallback for an open conversation: GET /api/messages/:id?after=<cursor>
 * (the stream at ./stream is preferred). `after` is the opaque (createdAt, id) cursor; a
 * bare ISO timestamp from an older client still works, without the same-millisecond tiebreak.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/messages/[id]">) {
  return handleApi(async () => {
    const viewer = await requireViewer();
    const { id } = await ctx.params;
    const messages = await messagesSince(viewer, id, parseMessageCursor(req.nextUrl.searchParams.get("after")));
    return NextResponse.json({ messages }, { headers: { "Cache-Control": "no-store" } });
  });
}
