import { connection, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { env } from "@/server/env";
import { logger } from "@/server/logger";
import { renderPrometheus, type GaugeSample } from "@/server/observability/metrics";
import { queueGauges } from "@/server/observability/queue-gauges";

/**
 * Prometheus scrape target: GET with `Authorization: Bearer $METRICS_TOKEN`. Returns 404 while
 * METRICS_TOKEN is empty. In-process metrics are per instance (scrape each one); the queue gauges come
 * from the database. See docs/OBSERVABILITY.md.
 */
export async function GET(req: NextRequest) {
  await connection(); // always evaluated per request, never prerendered
  const token = env().METRICS_TOKEN;
  if (!token) return new Response("Not found", { status: 404 });
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  // Compare byte lengths: timingSafeEqual throws on buffers of different sizes (non-ASCII input).
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return new Response("Forbidden", { status: 403 });
  }
  let gauges: GaugeSample[];
  try {
    gauges = [...(await queueGauges()), { name: "beehub_db_up", help: "Whether the metrics endpoint could read the database.", samples: [{ labels: {}, value: 1 }] }];
  } catch (err) {
    logger.warn("metrics.db_unavailable", { err });
    gauges = [{ name: "beehub_db_up", help: "Whether the metrics endpoint could read the database.", samples: [{ labels: {}, value: 0 }] }];
  }
  return new Response(renderPrometheus(gauges), {
    headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" },
  });
}
