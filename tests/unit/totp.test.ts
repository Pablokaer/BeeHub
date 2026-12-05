import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, generateTotpSecret, hotp, otpauthUri, totp, totpStep, verifyTotp } from "@/server/security/totp";
import { decryptSecret, encryptSecret } from "@/server/security/secret-box";
import { decodeEncryptionKey, parseEnv } from "@/server/env";
import { hasRecentTwoFactor, hasStaffAccess, STAFF_REAUTH_MINUTES } from "@/server/auth/types";
import { normalizeRecoveryCode } from "@/server/auth/two-factor";
import { required } from "@/lib/invariant";

describe("HOTP (RFC 4226 appendix D)", () => {
  const key = Buffer.from("12345678901234567890");
  const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  it.each(expected.map((code, counter) => [counter, code] as const))("counter %i → %s", (counter, code) => {
    expect(hotp(key, counter)).toBe(code);
  });
});

describe("TOTP (RFC 6238 appendix B)", () => {
  const seeds = {
    sha1: Buffer.from("12345678901234567890"),
    sha256: Buffer.from("12345678901234567890123456789012"),
    sha512: Buffer.from("1234567890123456789012345678901234567890123456789012345678901234"),
  };
  const vectors: [number, string, string, string][] = [
    [59, "94287082", "46119246", "90693936"],
    [1111111109, "07081804", "68084774", "25091201"],
    [1111111111, "14050471", "67062674", "99943326"],
    [1234567890, "89005924", "91819424", "93441116"],
    [2000000000, "69279037", "90698825", "38618901"],
    [20000000000, "65353130", "77737706", "47863826"],
  ];
  it.each(vectors)("T=%i", (t, sha1, sha256, sha512) => {
    expect(totp(seeds.sha1, t * 1000, { digits: 8, algorithm: "sha1" })).toBe(sha1);
    expect(totp(seeds.sha256, t * 1000, { digits: 8, algorithm: "sha256" })).toBe(sha256);
    expect(totp(seeds.sha512, t * 1000, { digits: 8, algorithm: "sha512" })).toBe(sha512);
  });

  it("verifies within ±1 step and returns the matching step", () => {
    const key = seeds.sha1;
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    expect(verifyTotp(key, totp(key, now), { timeMs: now })).toBe(step);
    expect(verifyTotp(key, totp(key, now - 30_000), { timeMs: now })).toBe(step - 1);
    expect(verifyTotp(key, totp(key, now + 30_000), { timeMs: now })).toBe(step + 1);
    expect(verifyTotp(key, totp(key, now - 60_000), { timeMs: now })).toBeNull();
    expect(verifyTotp(key, totp(key, now + 60_000), { timeMs: now })).toBeNull();
  });

  it("rejects malformed codes", () => {
    const key = seeds.sha1;
    for (const code of ["", "12345", "1234567", "abcdef", " 123456", "12345a"]) expect(verifyTotp(key, code)).toBeNull();
  });
});

describe("base32 (RFC 4648 section 10)", () => {
  it.each([
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"],
  ])("%j ↔ %s", (plain, encoded) => {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(plain);
  });
  it("ignores case, spaces and padding, and rejects other characters", () => {
    expect(base32Decode("mzxw 6ytb oi======").toString()).toBe("foobar");
    expect(() => base32Decode("MZXW1")).toThrow();
  });
  it("generates 160-bit secrets", () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(s);
  });
});

describe("otpauth URI", () => {
  it("encodes issuer, account and parameters", () => {
    const uri = otpauthUri({ issuer: "BeeHub", account: "ana+x@example.test", secret: "JBSWY3DPEHPK3PXP" });
    expect(uri.startsWith("otpauth://totp/BeeHub:ana%2Bx%40example.test?")).toBe(true);
    const params = new URL(uri).searchParams;
    expect(Object.fromEntries(params)).toEqual({ secret: "JBSWY3DPEHPK3PXP", issuer: "BeeHub", algorithm: "SHA1", digits: "6", period: "30" });
  });
});

describe("secret encryption at rest", () => {
  it("round-trips and binds the ciphertext to its context", () => {
    const sealed = encryptSecret("JBSWY3DPEHPK3PXP", "two-factor:u1");
    expect(sealed).toMatch(/^v2\.[A-Za-z0-9_-]{8}\./);
    expect(sealed).not.toContain("JBSWY3DPEHPK3PXP");
    expect(encryptSecret("JBSWY3DPEHPK3PXP", "two-factor:u1")).not.toBe(sealed); // random IV
    expect(decryptSecret(sealed, "two-factor:u1")).toBe("JBSWY3DPEHPK3PXP");
    expect(() => decryptSecret(sealed, "two-factor:u2")).toThrow();
  });
  it("detects tampering", () => {
    const [v, kid, iv, tag, ct] = encryptSecret("JBSWY3DPEHPK3PXP", "c").split(".");
    const flipped = Buffer.from(required(ct, "ciphertext part"), "base64url");
    flipped[0] = required(flipped[0], "first ciphertext byte") ^ 1;
    expect(() => decryptSecret([v, kid, iv, tag, flipped.toString("base64url")].join("."), "c")).toThrow();
    expect(() => decryptSecret([v, kid, iv, tag!.slice(0, 8), ct].join("."), "c")).toThrow();
    expect(() => decryptSecret(["v1", iv, tag!.slice(0, 8), ct].join("."), "c")).toThrow();
    expect(() => decryptSecret("plain-secret", "c")).toThrow(/format/);
  });
});

describe("TWO_FACTOR_ENCRYPTION_KEY", () => {
  const prod = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", TRUSTED_PROXY_HOPS: "0", MAIL_TRANSPORT: "log" };
  const make = (extra: Record<string, string>) => ({ ...prod, ...extra }) as unknown as NodeJS.ProcessEnv;

  it("accepts 32 bytes as hex or base64", () => {
    expect(decodeEncryptionKey("ab".repeat(32))).toHaveLength(32);
    expect(decodeEncryptionKey(Buffer.alloc(32, 7).toString("base64"))).toHaveLength(32);
    expect(decodeEncryptionKey(Buffer.alloc(32, 7).toString("base64url"))).toHaveLength(32);
    expect(decodeEncryptionKey(Buffer.alloc(16).toString("base64"))).toBeNull();
    expect(decodeEncryptionKey("not a key")).toBeNull();
  });
  it("is required in production", () => {
    expect(() => parseEnv(make({}))).toThrow(/TWO_FACTOR_ENCRYPTION_KEY must be set/);
    expect(() => parseEnv(make({ TWO_FACTOR_ENCRYPTION_KEY: "  " }))).toThrow(/TWO_FACTOR_ENCRYPTION_KEY must be set/);
    expect(parseEnv(make({ TWO_FACTOR_ENCRYPTION_KEY: "0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0" })).TWO_FACTOR_ENCRYPTION_KEY).toBeTruthy();
  });
  it("rejects a malformed key anywhere, and is optional outside production", () => {
    expect(() => parseEnv(make({ TWO_FACTOR_ENCRYPTION_KEY: "short" }))).toThrow(/32 bytes/);
    const dev = { DATABASE_URL: "postgresql://x", NODE_ENV: "development" };
    expect(() => parseEnv({ ...dev, TWO_FACTOR_ENCRYPTION_KEY: "short" } as unknown as NodeJS.ProcessEnv)).toThrow(/32 bytes/);
    expect(() => parseEnv(dev as unknown as NodeJS.ProcessEnv)).not.toThrow();
  });
  it("is exempt during next build", () => {
    expect(() => parseEnv(make({ NEXT_PHASE: "phase-production-build" }))).not.toThrow();
  });
});

describe("staff access window", () => {
  const now = Date.now();
  const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000);
  it("requires a second factor within the window", () => {
    expect(hasRecentTwoFactor({ twoFactorVerifiedAt: at(1) }, now)).toBe(true);
    expect(hasRecentTwoFactor({ twoFactorVerifiedAt: at(STAFF_REAUTH_MINUTES + 1) }, now)).toBe(false);
    expect(hasRecentTwoFactor({ twoFactorVerifiedAt: null }, now)).toBe(false);
    expect(hasRecentTwoFactor({}, now)).toBe(false);
  });
  it("grants staff powers only to staff", () => {
    expect(hasStaffAccess({ role: "MODERATOR", twoFactorVerifiedAt: new Date() })).toBe(true);
    expect(hasStaffAccess({ role: "ADMIN", twoFactorVerifiedAt: null })).toBe(false);
    expect(hasStaffAccess({ role: "USER", twoFactorVerifiedAt: new Date() })).toBe(false);
  });
});

describe("recovery code input", () => {
  it("ignores case, spaces and dashes, and reads 0/1 as o/l", () => {
    expect(normalizeRecoveryCode(" ABCD-efgh ijkl-mn01 ")).toBe("abcdefghijklmnol");
  });
});
