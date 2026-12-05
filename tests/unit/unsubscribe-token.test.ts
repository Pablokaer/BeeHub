import { describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ UNSUBSCRIBE_SECRET: "unit-test-unsubscribe-key-0123456789abcdefXYZ", APP_URL: "https://beehub.app" }));
vi.mock("@/server/env", () => ({ env: () => settings }));

import {
  UNSUBSCRIBE_TOKEN_TTL_MS, createUnsubscribeToken, listUnsubscribeHeaders, unsubscribePageUrl, verifyUnsubscribeToken,
} from "@/server/mail/unsubscribe-token";

const A = "cmaaaaaaaaaaaaaaaaaaaaaaa";
const B = "cmbbbbbbbbbbbbbbbbbbbbbbb";

describe("unsubscribe tokens", () => {
  it("round-trips the user and the scope", () => {
    expect(verifyUnsubscribeToken(createUnsubscribeToken(A, "ALL"))).toEqual({ userId: A, scope: "ALL" });
    expect(verifyUnsubscribeToken(createUnsubscribeToken(A, "NEW_MESSAGE"))).toEqual({ userId: A, scope: "NEW_MESSAGE" });
  });

  it("a token for user A can't be turned into one for user B, or for another scope", () => {
    const token = createUnsubscribeToken(A, "POST_LIKE");
    expect(verifyUnsubscribeToken(token.replace(A, B))).toBeNull();
    expect(verifyUnsubscribeToken(token.replace("POST_LIKE", "ALL"))).toBeNull();
    const [user, scope, exp, sig] = token.split(".");
    expect(verifyUnsubscribeToken([user, scope, String(Number(exp) + 3600), sig].join("."))).toBeNull();
    expect(verifyUnsubscribeToken(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeNull();
  });

  it("expires", () => {
    const issued = Date.now() - UNSUBSCRIBE_TOKEN_TTL_MS - 1000;
    expect(verifyUnsubscribeToken(createUnsubscribeToken(A, "ALL", issued))).toBeNull();
    expect(verifyUnsubscribeToken(createUnsubscribeToken(A, "ALL"), Date.now() + UNSUBSCRIBE_TOKEN_TTL_MS - 60_000)).not.toBeNull();
  });

  it("depends on UNSUBSCRIBE_SECRET", () => {
    const token = createUnsubscribeToken(A, "ALL");
    const previous = settings.UNSUBSCRIBE_SECRET;
    settings.UNSUBSCRIBE_SECRET = "another-unsubscribe-key-0123456789abcdefXYZ";
    try {
      expect(verifyUnsubscribeToken(token)).toBeNull();
    } finally {
      settings.UNSUBSCRIBE_SECRET = previous;
    }
  });

  it.each([undefined, null, 42, "", "a.b.c.d", `${A}.NOT_A_TYPE.9999999999.${"x".repeat(43)}`, "x".repeat(300)])("refuses %s", (value) => {
    expect(verifyUnsubscribeToken(value)).toBeNull();
  });

  it("builds the RFC 8058 headers and the page link", () => {
    const token = createUnsubscribeToken(A, "ALL");
    expect(listUnsubscribeHeaders(token)).toEqual({
      "List-Unsubscribe": `<https://beehub.app/api/email/unsubscribe?token=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(unsubscribePageUrl(token)).toBe(`https://beehub.app/unsubscribe?token=${token}`);
  });
});
