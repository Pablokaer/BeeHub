import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RETENTION } from "@/lib/legal";
import {
  AUDIT_LOG_IP_RETENTION_DAYS,
  EMAIL_OUTBOX_RETENTION_DAYS,
  READ_NOTIFICATION_RETENTION_DAYS,
  REPORT_EVIDENCE_RETENTION_DAYS,
  RESOLVED_REPORT_RETENTION_DAYS,
} from "@/server/retention";
import { required } from "@/lib/invariant";

const root = path.resolve(import.meta.dirname, "../..");
const DAY = 24 * 60 * 60 * 1000;

/** RFC 9116 fields, ignoring comments; a field may repeat (Contact). */
function fields(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("#")) continue;
    const m = /^([A-Za-z-]+):\s*(.+)$/.exec(line);
    expect(m, `malformed line: ${line}`).not.toBeNull();
    const [, rawKey, value] = m ?? [];
    if (!rawKey || !value) throw new Error(`malformed line: ${line}`);
    const key = rawKey.toLowerCase();
    out.set(key, [...(out.get(key) ?? []), value.trim()]);
  }
  return out;
}

describe("vulnerability disclosure", () => {
  it("publishes SECURITY.md", () => {
    expect(existsSync(path.join(root, "SECURITY.md"))).toBe(true);
  });

  it("serves a valid /.well-known/security.txt (RFC 9116)", () => {
    const f = fields(readFileSync(path.join(root, "public/.well-known/security.txt"), "utf8"));
    const contacts = f.get("contact") ?? [];
    expect(contacts.length).toBeGreaterThan(0);
    for (const c of contacts) expect(c).toMatch(/^(https:\/\/|mailto:|tel:)/);
    expect(f.get("policy")?.[0]).toMatch(/^https:\/\/.+SECURITY\.md$/);

    const expires = f.get("expires") ?? [];
    expect(expires).toHaveLength(1);
    const at = Date.parse(required(expires[0], "Expires value"));
    expect(Number.isNaN(at)).toBe(false);
    // An expired file must be ignored by readers: renew it (at most a year ahead, per the RFC).
    expect(at, "security.txt Expires has passed: renew it").toBeGreaterThan(Date.now());
    expect(at - Date.now()).toBeLessThanOrEqual(366 * DAY);
  });
});

describe("retention periods in the privacy policy", () => {
  // The texts are pre-filled from the enforced constants: changing a period means changing both.
  it.each([
    ["securityLogs", AUDIT_LOG_IP_RETENTION_DAYS],
    ["emailRecords", EMAIL_OUTBOX_RETENTION_DAYS],
    ["notifications", READ_NOTIFICATION_RETENTION_DAYS],
    ["moderation", RESOLVED_REPORT_RETENTION_DAYS],
    ["moderation", REPORT_EVIDENCE_RETENTION_DAYS],
  ] as const)("RETENTION.%s states %i days", (key, days) => {
    expect(RETENTION[key]).toContain(`${days} days`);
  });
});
