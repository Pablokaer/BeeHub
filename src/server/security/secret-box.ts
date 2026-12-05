import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { decodeEncryptionKey, env } from "../env";

/**
 * Authenticated encryption for small secrets stored in the database (TOTP seeds), with AES-256-GCM
 * and the key from TWO_FACTOR_ENCRYPTION_KEY. `context` is bound as additional data (e.g. the owner's
 * user id), so a ciphertext copied to another row does not decrypt.
 *
 * Format: v1.<iv>.<tag>.<ciphertext>, each part base64url. The version prefix leaves room for key rotation.
 */

const VERSION = "v1";
// Development and test only: parseEnv refuses to start production without a real key.
const DEV_KEY = createHash("sha256").update("beehub-development-two-factor-key").digest();

function key(): Buffer {
  const raw = env().TWO_FACTOR_ENCRYPTION_KEY;
  return raw.trim() ? decodeEncryptionKey(raw)! : DEV_KEY;
}

export function encryptSecret(plaintext: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

/** Throws when the value was tampered with, encrypted under another key or for another context. */
export function decryptSecret(sealed: string, context: string): string {
  const [version, iv, tag, ct] = sealed.split(".");
  if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error("Unsupported secret format");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
