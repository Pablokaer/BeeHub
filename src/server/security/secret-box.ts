import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { decodeEncryptionKey, env } from "../env";
import { required } from "@/lib/invariant";

/**
 * Authenticated encryption for small secrets stored in the database (TOTP seeds), with AES-256-GCM.
 * `context` is bound as additional data (e.g. the owner's user id), so a ciphertext copied to another
 * row does not decrypt.
 *
 * Keys: TWO_FACTOR_ENCRYPTION_KEY encrypts; TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS (optional) is only read,
 * while a rotation is in progress (docs/PRODUCTION.md, "Rotating TWO_FACTOR_ENCRYPTION_KEY").
 *
 * Formats, each part base64url:
 *   v2.<kid>.<iv>.<tag>.<ciphertext>  written now; `kid` names the key (a truncated hash of it, not secret)
 *   v1.<iv>.<tag>.<ciphertext>        written before key ids; still read, trying the current key, then the previous one
 */

/** Development and test only: parseEnv refuses to start production without a real key. */
const DEV_KEY = createHash("sha256").update("beehub-development-two-factor-key").digest();

export type SecretKeyring = { current: Buffer; previous?: Buffer | null };

/** Public id of a key: 8 base64url characters of a domain-separated SHA-256 (48 bits; reveals nothing about the key). */
export function keyId(key: Buffer): string {
  return createHash("sha256").update("beehub-secret-box-kid:").update(key).digest("base64url").slice(0, 8);
}

function seal(key: Buffer, plaintext: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v2", keyId(key), iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

function open(key: Buffer, iv: string, tag: string, ct: string, context: string): string {
  const tagBytes = Buffer.from(tag, "base64url");
  if (tagBytes.length !== 16) throw new Error("Unsupported secret format");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(tagBytes);
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/** Encryption with an explicit keyring (pure; `encryptSecret`/`decryptSecret` use the keys from the environment). */
export function secretBox(keys: SecretKeyring) {
  const ring = [keys.current, ...(keys.previous ? [keys.previous] : [])];
  const currentKid = keyId(keys.current);

  return {
    encrypt: (plaintext: string, context: string) => seal(keys.current, plaintext, context),

    /** Throws when the value was tampered with, encrypted under an unknown key or for another context. */
    decrypt(sealed: string, context: string): string {
      const parts = sealed.split(".");
      if (parts[0] === "v2" && parts.length === 5 && parts.every(Boolean)) {
        const [, kid, iv, tag, ct] = parts as [string, string, string, string, string];
        const key = ring.find((k) => keyId(k) === kid);
        if (!key) throw new Error("Secret was encrypted under a key that is not configured");
        return open(key, iv, tag, ct, context);
      }
      if (parts[0] === "v1" && parts.length === 4 && parts[1] && parts[2]) {
        const [, iv, tag, ct] = parts as [string, string, string, string];
        let failure: unknown;
        for (const key of ring) {
          try {
            return open(key, iv, tag, ct, context);
          } catch (e) {
            failure = e;
          }
        }
        throw failure;
      }
      throw new Error("Unsupported secret format");
    },

    /** True unless `sealed` is already in the current format under the current key (the rotation job rewrites the rest). */
    needsReencryption(sealed: string): boolean {
      const [version, kid] = sealed.split(".");
      return version !== "v2" || kid !== currentKid;
    },
  };
}

/** The keyring from the environment; the public development key stands in for an unset current key outside production. */
export function keyringFromEnv(): SecretKeyring {
  const e = env();
  const current = e.TWO_FACTOR_ENCRYPTION_KEY.trim() ? required(decodeEncryptionKey(e.TWO_FACTOR_ENCRYPTION_KEY), "TWO_FACTOR_ENCRYPTION_KEY is validated by env()") : DEV_KEY;
  const previous = e.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS.trim() ? required(decodeEncryptionKey(e.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS), "TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS is validated by env()") : null;
  return { current, previous };
}

export function encryptSecret(plaintext: string, context: string): string {
  return secretBox(keyringFromEnv()).encrypt(plaintext, context);
}

/** Throws when the value was tampered with, encrypted under an unknown key or for another context. */
export function decryptSecret(sealed: string, context: string): string {
  return secretBox(keyringFromEnv()).decrypt(sealed, context);
}
