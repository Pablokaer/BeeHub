import { getViewer } from "@/server/auth/viewer";
import { canReadMedia } from "@/server/media-access";
import { openMedia, statMedia } from "@/server/uploads";

const MEDIA_HEADERS = {
  "Content-Type": "image/webp",
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'",
};

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "private, no-store" } });

/** The media key when the viewer may read it; null otherwise (unknown, private, removed...). */
async function authorizedKey(ctx: RouteContext<"/api/media/[...key]">): Promise<string | null> {
  const { key } = await ctx.params;
  const mediaKey = key.join("/");
  return (await canReadMedia(await getViewer(), mediaKey)) ? mediaKey : null;
}

/** Re-authorize every read so removed/private attachments cannot remain in public caches. */
export async function GET(req: Request, ctx: RouteContext<"/api/media/[...key]">) {
  const mediaKey = await authorizedKey(ctx);
  if (!mediaKey) return notFound();
  // Authorized above; only now is the object fetched from storage, and its body is streamed.
  const object = await openMedia(mediaKey);
  if (!object) return notFound();
  if (req.method === "HEAD") {
    // Defensive: the HEAD export below handles HEAD, but a body nobody reads would hold an S3 socket or
    // a file descriptor open, so release it.
    await object.body.cancel().catch(() => {});
    return new Response(null, { headers: MEDIA_HEADERS });
  }
  return new Response(object.body, { headers: MEDIA_HEADERS });
}

/**
 * Explicit HEAD: Next would otherwise run GET and drop its body without cancelling the stream,
 * leaking a socket (S3) or file descriptor (local) per request. Same check, metadata only.
 */
export async function HEAD(_req: Request, ctx: RouteContext<"/api/media/[...key]">) {
  const mediaKey = await authorizedKey(ctx);
  if (!mediaKey) return notFound();
  if (!(await statMedia(mediaKey))) return notFound();
  return new Response(null, { headers: MEDIA_HEADERS });
}
