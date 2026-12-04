import "server-only";
import { redactFields } from "./security/log-redact";

type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const lvl = (process.env.LOG_LEVEL as Level) || "info";
  return order[lvl] ?? order.info;
}

/**
 * Structured JSON-lines logger. One line per event, safe to ship to any log collector: fields pass
 * through `redactFields` (security/log-redact.ts), which drops emails, IPs, credentials and message
 * bodies and keeps `err` as a scrubbed name, code, message and stack.
 */
function log(level: Level, event: string, fields: Record<string, unknown> = {}) {
  if (order[level] < threshold()) return;
  const entry: Record<string, unknown> = { ts: new Date().toISOString(), level, event };
  Object.assign(entry, redactFields(fields));
  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (event: string, fields?: Record<string, unknown>) => log("debug", event, fields),
  info: (event: string, fields?: Record<string, unknown>) => log("info", event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => log("warn", event, fields),
  error: (event: string, fields?: Record<string, unknown>) => log("error", event, fields),
};
