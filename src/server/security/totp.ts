import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { at } from "@/lib/invariant";

/**
 * Time-based one-time passwords (RFC 6238) on top of HOTP (RFC 4226), with node:crypto only.
 * The app uses the parameters every authenticator app supports: HMAC-SHA1, 6 digits, 30-second steps.
 */

export type TotpAlgorithm = "sha1" | "sha256" | "sha512";
export type TotpOptions = { digits?: number; stepSec?: number; algorithm?: TotpAlgorithm };

const DEFAULTS = { digits: 6, stepSec: 30, algorithm: "sha1" as TotpAlgorithm };

/** Secret size for new enrolments: 160 bits, the HMAC-SHA1 block recommended by RFC 4226. */
export const TOTP_SECRET_BYTES = 20;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding (the form authenticator apps expect). */
export function base32Encode(buf: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32, ignoring case, spaces, dashes and padding. Throws on any other character. */
export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(TOTP_SECRET_BYTES));
}

/** HOTP (RFC 4226 section 5.3): dynamic truncation of HMAC(key, counter). */
export function hotp(key: Uint8Array, counter: number, { digits = DEFAULTS.digits, algorithm = DEFAULTS.algorithm }: TotpOptions = {}): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, key).update(msg).digest();
  const offset = at(mac, mac.length - 1) & 0x0f;
  const binary = ((at(mac, offset) & 0x7f) << 24) | (at(mac, offset + 1) << 16) | (at(mac, offset + 2) << 8) | at(mac, offset + 3);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The time step (RFC 6238 "T") containing `timeMs`. */
export function totpStep(timeMs: number, stepSec = DEFAULTS.stepSec) {
  return Math.floor(timeMs / 1000 / stepSec);
}

export function totp(key: Uint8Array, timeMs: number, opts: TotpOptions = {}): string {
  return hotp(key, totpStep(timeMs, opts.stepSec), opts);
}

/**
 * Checks `code` against the steps around `timeMs` (±`window` steps for clock drift) and returns the
 * matching step, or null. Callers store the step and refuse it (and earlier ones) next time, so a
 * code can't be replayed. Every candidate is compared in constant time.
 */
export function verifyTotp(key: Uint8Array, code: string, { timeMs = Date.now(), window = 1, ...opts }: TotpOptions & { timeMs?: number; window?: number } = {}): number | null {
  const digits = opts.digits ?? DEFAULTS.digits;
  if (!new RegExp(`^\\d{${digits}}$`).test(code)) return null;
  const now = totpStep(timeMs, opts.stepSec);
  const given = Buffer.from(code);
  let matched: number | null = null;
  for (let step = now - window; step <= now + window; step++) {
    if (step < 0) continue;
    if (timingSafeEqual(Buffer.from(hotp(key, step, opts)), given) && matched === null) matched = step;
  }
  return matched;
}

/** Key URI for authenticator apps (https://github.com/google/google-authenticator/wiki/Key-Uri-Format). */
export function otpauthUri({ issuer, account, secret }: { issuer: string; account: string; secret: string }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: String(DEFAULTS.digits), period: String(DEFAULTS.stepSec) });
  return `otpauth://totp/${label}?${params.toString()}`;
}
