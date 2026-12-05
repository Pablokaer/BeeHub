import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CHALLENGE_ORIGIN, challengeConfigured } from "@/lib/challenge";
import { buildCsp } from "@/lib/csp";
import { proxy } from "@/proxy";
import { assertPasswordNotBreached, pwnedPasswordCount, setBreachedPasswordCheck } from "@/server/security/pwned-passwords";
import { verifyTurnstileToken } from "@/server/security/turnstile";

/** A mocked fetch answering with `body`, recording its calls. */
function fetchReturning(body: string | object, status = 200) {
  return vi.fn<typeof fetch>(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setBreachedPasswordCheck(async () => false);
});

describe("Have I Been Pwned range check", () => {
  const password = "correct horse battery";
  // SHA-1 of the password above, as the range API expects (printf %s "correct horse battery" | sha1sum).
  const hash = "98DECC62ECE399A22ED30D490EF333BE7FDE7385";

  it("sends only the 5-character hash prefix, asks for padding and finds the suffix", async () => {
    const f = fetchReturning(`0018A45C4D1DEF81644B54AB7F969B88D65:3\r\n${hash.slice(5)}:42\r\nFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:0`);
    await expect(pwnedPasswordCount(password, { fetch: f })).resolves.toBe(42);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(new Headers(init?.headers).get("Add-Padding")).toBe("true");
    expect(String(url)).not.toContain(hash.slice(5));
    expect(JSON.stringify(init)).not.toContain(password);
  });

  it("treats absent suffixes and zero-count padding entries as not breached", async () => {
    await expect(pwnedPasswordCount(password, { fetch: fetchReturning("0018A45C4D1DEF81644B54AB7F969B88D65:3") })).resolves.toBe(0);
    await expect(pwnedPasswordCount(password, { fetch: fetchReturning(`${hash.slice(5)}:0`) })).resolves.toBe(0);
  });

  it("matches suffixes case-insensitively", async () => {
    await expect(pwnedPasswordCount(password, { fetch: fetchReturning(`${hash.slice(5).toLowerCase()}:5`) })).resolves.toBe(5);
  });

  it("returns null on errors, error statuses and timeouts, logging without the password or hash", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubEnv("LOG_LEVEL", "warn");
    await expect(pwnedPasswordCount(password, { fetch: vi.fn<typeof fetch>(async () => { throw new TypeError("fetch failed"); }) })).resolves.toBeNull();
    await expect(pwnedPasswordCount(password, { fetch: fetchReturning("", 503) })).resolves.toBeNull();
    const hanging = vi.fn<typeof fetch>((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    }));
    await expect(pwnedPasswordCount(password, { fetch: hanging, timeoutMs: 20 })).resolves.toBeNull();
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("security.pwned_passwords_unavailable");
    expect(logged).not.toContain(password);
    expect(logged).not.toContain(hash.slice(0, 5));
  });

  it("fails open: an unreachable service accepts the password", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const f = vi.fn<typeof fetch>(async () => { throw new TypeError("fetch failed"); });
    vi.stubGlobal("fetch", f);
    setBreachedPasswordCheck(null);
    await expect(assertPasswordNotBreached(password)).resolves.toBeUndefined();
    expect(f).toHaveBeenCalledOnce();
  });

  it("rejects a breached password with a field error", async () => {
    vi.stubGlobal("fetch", fetchReturning(`${hash.slice(5)}:7`));
    setBreachedPasswordCheck(null);
    await expect(assertPasswordNotBreached(password)).rejects.toMatchObject({ code: "VALIDATION", fieldErrors: { password: expect.stringMatching(/breach/) } });
  });
});

describe("Turnstile verification", () => {
  const ok = { success: true, action: "signup" };

  it("posts the secret, token and client address and accepts a matching success", async () => {
    const f = fetchReturning(ok);
    await expect(verifyTurnstileToken("secret-key", "tok", { ip: "203.0.113.9", action: "signup", fetch: f })).resolves.toBe(true);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(`${CHALLENGE_ORIGIN}/turnstile/v0/siteverify`);
    expect(init?.method).toBe("POST");
    const body = new URLSearchParams(String(init?.body));
    expect(Object.fromEntries(body)).toEqual({ secret: "secret-key", response: "tok", remoteip: "203.0.113.9" });
  });

  it("rejects failures, tokens for another form and missing or oversized tokens", async () => {
    await expect(verifyTurnstileToken("s", "tok", { action: "signup", fetch: fetchReturning({ success: false, "error-codes": ["invalid-input-response"] }) })).resolves.toBe(false);
    await expect(verifyTurnstileToken("s", "tok", { action: "login", fetch: fetchReturning(ok) })).resolves.toBe(false);
    const f = fetchReturning(ok);
    await expect(verifyTurnstileToken("s", "", { action: "signup", fetch: f })).resolves.toBe(false);
    await expect(verifyTurnstileToken("s", "x".repeat(2049), { action: "signup", fetch: f })).resolves.toBe(false);
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses tokens solved on another hostname, and skips the check when the answer has none", async () => {
    const opts = { action: "signup" as const, hostname: "beehub.example" };
    await expect(verifyTurnstileToken("s", "tok", { ...opts, fetch: fetchReturning({ ...ok, hostname: "evil.example" }) })).resolves.toBe(false);
    await expect(verifyTurnstileToken("s", "tok", { ...opts, fetch: fetchReturning({ ...ok, hostname: "BeeHub.example" }) })).resolves.toBe(true);
    await expect(verifyTurnstileToken("s", "tok", { ...opts, fetch: fetchReturning(ok) })).resolves.toBe(true);
  });

  it("fails closed when the provider errors or is unreachable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(verifyTurnstileToken("s", "tok", { action: "signup", fetch: fetchReturning("", 500) })).resolves.toBe(false);
    await expect(verifyTurnstileToken("s", "tok", { action: "signup", fetch: vi.fn<typeof fetch>(async () => { throw new TypeError("fetch failed"); }) })).resolves.toBe(false);
  });
});

describe("challenge flag and CSP", () => {
  it("is on only when both keys are set", () => {
    expect(challengeConfigured({})).toBe(false);
    expect(challengeConfigured({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: " " })).toBe(false);
    expect(challengeConfigured({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" })).toBe(true);
  });

  it("allows the provider's script and frames only when the challenge is on", () => {
    const off = buildCsp("abc123");
    expect(off).not.toContain(CHALLENGE_ORIGIN);
    expect(off).not.toContain("frame-src");
    const on = buildCsp("abc123", { challenge: true });
    const scriptSrc = on.split("; ").find((d) => d.startsWith("script-src "))!;
    expect(scriptSrc).toContain("'nonce-abc123'");
    expect(scriptSrc.split(" ")).toContain(CHALLENGE_ORIGIN);
    expect(on).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(on).toContain(`frame-src 'self' ${CHALLENGE_ORIGIN}`);
    expect(on).toContain("frame-ancestors 'none'");
  });

  it("the proxy widens the per-request CSP only when the challenge is configured", async () => {
    vi.stubEnv("TURNSTILE_SITE_KEY", "");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    const off = (await proxy(new NextRequest("http://localhost/signup"))).headers.get("Content-Security-Policy");
    expect(off).toContain("'nonce-");
    expect(off).not.toContain(CHALLENGE_ORIGIN);
    vi.stubEnv("TURNSTILE_SITE_KEY", "site");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "secret");
    const on = (await proxy(new NextRequest("http://localhost/signup"))).headers.get("Content-Security-Policy");
    expect(on).toContain("'nonce-");
    expect(on).toContain(`frame-src 'self' ${CHALLENGE_ORIGIN}`);
  });
});
