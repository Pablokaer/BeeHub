import { describe, expect, it } from "vitest";
import { compareMessages, encodeMessageCursor, parseMessageCursor } from "@/lib/message-cursor";
import { backoffDelay } from "@/lib/backoff";

describe("message cursor", () => {
  it("round-trips createdAt and id", () => {
    const createdAt = new Date("2026-12-04T10:00:00.123Z");
    const raw = encodeMessageCursor({ createdAt, id: "cmabc123" });
    expect(parseMessageCursor(raw)).toEqual({ createdAt, id: "cmabc123" });
    expect(parseMessageCursor(encodeMessageCursor({ createdAt: createdAt.toISOString(), id: "cmabc123" }))).toEqual({ createdAt, id: "cmabc123" });
  });

  it("accepts the old ISO cursor without a tiebreak and degrades junk to the start", () => {
    expect(parseMessageCursor("2026-12-04T10:00:00.123Z")).toEqual({ createdAt: new Date("2026-12-04T10:00:00.123Z"), id: null });
    for (const junk of [null, "", "nope", "12_<script>", "x".repeat(500)]) expect(parseMessageCursor(junk)).toEqual({ createdAt: new Date(0), id: null });
  });

  it("orders by createdAt, then id", () => {
    const t = "2026-12-04T10:00:00.000Z";
    const sorted = [{ createdAt: t, id: "b" }, { createdAt: "2026-12-04T09:00:00.000Z", id: "z" }, { createdAt: t, id: "a" }].sort(compareMessages);
    expect(sorted.map((m) => m.id)).toEqual(["z", "a", "b"]);
  });
});

describe("backoffDelay", () => {
  it("doubles from 4 s, caps at 60 s and stays within ±20% jitter", () => {
    const mid = { random: () => 0.5 };
    expect([0, 1, 2, 3, 4, 10].map((n) => backoffDelay(n, mid))).toEqual([4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(backoffDelay(0, { random: () => 0 })).toBe(4_000);
    expect(backoffDelay(1, { random: () => 0 })).toBe(6_400);
    expect(backoffDelay(1, { random: () => 1 })).toBe(9_600);
    expect(backoffDelay(10, { random: () => 1 })).toBe(60_000);
  });
});
