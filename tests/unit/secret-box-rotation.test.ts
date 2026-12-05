import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { keyId, secretBox } from "@/server/security/secret-box";
import { parseEnv } from "@/server/env";

// Obviously fake keys: all zeros, and the bytes of the text "test-only".
const ZERO_KEY = Buffer.alloc(32);
const TEST_ONLY_KEY = Buffer.from("test-only".padEnd(32, "-"));
const SEED = "JBSWY3DPEHPK3PXP";

/** A secret in the format written before key ids (v1.<iv>.<tag>.<ciphertext>). */
function sealV1(key: Buffer, plaintext: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

describe("secret box key ids", () => {
  it("writes v2 with the current key's id, which is stable and differs per key", () => {
    expect(keyId(ZERO_KEY)).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(keyId(ZERO_KEY)).toBe(keyId(Buffer.alloc(32)));
    expect(keyId(ZERO_KEY)).not.toBe(keyId(TEST_ONLY_KEY));
    const sealed = secretBox({ current: TEST_ONLY_KEY }).encrypt(SEED, "two-factor:u1");
    expect(sealed.split(".")).toHaveLength(5);
    expect(sealed.startsWith(`v2.${keyId(TEST_ONLY_KEY)}.`)).toBe(true);
    expect(sealed).not.toContain(SEED);
  });

  it("binds v2 ciphertexts to their context", () => {
    const box = secretBox({ current: TEST_ONLY_KEY });
    const sealed = box.encrypt(SEED, "two-factor:u1");
    expect(box.decrypt(sealed, "two-factor:u1")).toBe(SEED);
    expect(() => box.decrypt(sealed, "two-factor:u2")).toThrow();
  });

  it("refuses a kid that was swapped onto another key's ciphertext", () => {
    const box = secretBox({ current: TEST_ONLY_KEY, previous: ZERO_KEY });
    const parts = secretBox({ current: ZERO_KEY }).encrypt(SEED, "c").split(".");
    parts[1] = keyId(TEST_ONLY_KEY);
    expect(() => box.decrypt(parts.join("."), "c")).toThrow();
  });
});

describe("secret box rotation", () => {
  const old = secretBox({ current: ZERO_KEY });
  const rotating = secretBox({ current: TEST_ONLY_KEY, previous: ZERO_KEY });
  const rotated = secretBox({ current: TEST_ONLY_KEY });

  it("reads v2 secrets under the previous key while it is configured, and refuses them after", () => {
    const sealed = old.encrypt(SEED, "c");
    expect(rotating.decrypt(sealed, "c")).toBe(SEED);
    expect(() => rotated.decrypt(sealed, "c")).toThrow(/not configured/);
  });

  it("keeps reading v1 secrets under the current or the previous key", () => {
    expect(old.decrypt(sealV1(ZERO_KEY, SEED, "c"), "c")).toBe(SEED);
    expect(rotating.decrypt(sealV1(ZERO_KEY, SEED, "c"), "c")).toBe(SEED);
    expect(rotating.decrypt(sealV1(TEST_ONLY_KEY, SEED, "c"), "c")).toBe(SEED);
    expect(() => rotated.decrypt(sealV1(ZERO_KEY, SEED, "c"), "c")).toThrow();
    expect(() => rotating.decrypt(sealV1(ZERO_KEY, SEED, "c"), "other")).toThrow();
  });

  it("always encrypts with the current key", () => {
    const sealed = rotating.encrypt(SEED, "c");
    expect(rotated.decrypt(sealed, "c")).toBe(SEED);
    expect(() => old.decrypt(sealed, "c")).toThrow();
  });

  it("marks everything but v2 under the current key for re-encryption", () => {
    expect(rotating.needsReencryption(sealV1(TEST_ONLY_KEY, SEED, "c"))).toBe(true);
    expect(rotating.needsReencryption(old.encrypt(SEED, "c"))).toBe(true);
    expect(rotating.needsReencryption(rotating.encrypt(SEED, "c"))).toBe(false);
    expect(rotating.needsReencryption("garbage")).toBe(true);
  });

  it("refuses malformed values", () => {
    for (const bad of ["", "v2", "v2.kid.iv.tag", "v2..iv.tag.ct", "v3.a.b.c.d", "v1.a.b", "plain-secret"]) {
      expect(() => rotating.decrypt(bad, "c")).toThrow();
    }
  });
});

describe("TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS", () => {
  // Computed from "test-only" at run time: production refuses obviously fake keys, so these must look random.
  const current = createHash("sha256").update("test-only:current").digest("hex");
  const previous = createHash("sha256").update("test-only:previous").digest("hex");
  const dev = { DATABASE_URL: "postgresql://x", NODE_ENV: "development" };
  const prod = { DATABASE_URL: "postgresql://x", NODE_ENV: "production", TRUSTED_PROXY_HOPS: "0", MAIL_TRANSPORT: "log", TWO_FACTOR_ENCRYPTION_KEY: current };
  const parse = (source: Record<string, string>) => parseEnv(source as unknown as NodeJS.ProcessEnv);

  it("is optional", () => {
    expect(parse(dev).TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS).toBe("");
    expect(parse({ ...prod, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: "  " }).TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS.trim()).toBe("");
  });

  it("must be a well-formed key, in every environment", () => {
    expect(() => parse({ ...dev, TWO_FACTOR_ENCRYPTION_KEY: current, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: "short" })).toThrow(/TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS must be 32 bytes/);
    expect(() => parse({ ...prod, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: "short" })).toThrow(/TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS must be 32 bytes/);
  });

  it("needs the current key set, and a different one", () => {
    expect(() => parse({ ...dev, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: previous })).toThrow(/TWO_FACTOR_ENCRYPTION_KEY is not/);
    expect(() => parse({ ...dev, TWO_FACTOR_ENCRYPTION_KEY: current, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: current })).toThrow(/same key/);
    // The same bytes written another way are the same key.
    const asBase64 = Buffer.from(current, "hex").toString("base64");
    expect(() => parse({ ...dev, TWO_FACTOR_ENCRYPTION_KEY: current, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: asBase64 })).toThrow(/same key/);
  });

  it("refuses a placeholder in production", () => {
    expect(() => parse({ ...prod, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: ZERO_KEY.toString("hex") })).toThrow(/TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS is a placeholder/);
    expect(() => parse({ ...prod, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: TEST_ONLY_KEY.toString("base64") })).toThrow(/TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS is a placeholder/);
  });

  it("accepts a real previous key in production", () => {
    expect(parse({ ...prod, TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: previous }).TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS).toBe(previous);
  });
});
