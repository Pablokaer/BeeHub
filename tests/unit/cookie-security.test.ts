import { describe, expect, it } from "vitest";
import { sessionCookieSecure } from "@/server/auth/cookie-security";
import { appUrlProblem } from "@/server/env-secrets";

describe("session cookie Secure attribute", () => {
  it("is set in production on https", () => {
    expect(sessionCookieSecure("production", "https://beehub.app")).toBe(true);
    expect(sessionCookieSecure("production", "https://localhost:3000")).toBe(true);
  });

  it("is dropped in production only on loopback http, the one http origin production accepts", () => {
    for (const url of ["http://localhost:3100", "http://127.0.0.1:3000", "http://[::1]:3000"]) {
      expect(appUrlProblem(url)).toBeNull();
      expect(sessionCookieSecure("production", url)).toBe(false);
    }
  });

  it("can never be dropped on a public production host: env validation refuses its http APP_URL", () => {
    expect(appUrlProblem("http://beehub.app")).not.toBeNull();
  });

  it("is never set outside production", () => {
    expect(sessionCookieSecure("development", "https://beehub.app")).toBe(false);
    expect(sessionCookieSecure("test", "http://localhost:3000")).toBe(false);
  });
});
