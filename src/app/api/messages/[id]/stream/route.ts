import { type NextRequest } from "next/server";
import { handleApi } from "@/server/http";
import { requireViewer } from "@/server/auth/viewer";
import { messagesSince } from "@/server/messaging";
import { parseMessageCursor } from "@/lib/message-cursor";
import { messageEventStream } from "@/server/realtime/message-stream";

/**
 * Server-sent events for an open conversation: GET /api/messages/:id/stream?after=<cursor>
 * Same auth and participant check as the polling route; it runs on the Node.js runtime at
 * request time (Cache Components: the cookie read makes it dynamic, and `runtime` /
 * `dynamic` exports are not supported).
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/messages/[id]/stream">) {
  return handleApi(async () => {
    const viewer = await requireViewer();
    const { id } = await ctx.params;
    // EventSource resends the last event id when it reconnects on its own.
    const after = parseMessageCursor(req.headers.get("last-event-id") ?? req.nextUrl.searchParams.get("after"));
    // Throws (404) before any stream is opened when the viewer isn't a participant.
    const initial = await messagesSince(viewer, id, after);
    return new Response(messageEventStream(viewer, id, after, initial, req.signal), {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        // Disable proxy buffering (nginx) so events are delivered as they are written.
        "X-Accel-Buffering": "no",
      },
    });
  });
}
