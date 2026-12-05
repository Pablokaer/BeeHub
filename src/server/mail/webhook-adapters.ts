/**
 * Bounce and complaint webhooks: credential checks and provider payload mappings (pure, no database).
 *
 * Every provider endpoint (`POST /api/webhooks/email-events/<provider>`) runs the same pipeline:
 * verify the request with the provider's scheme, map its JSON to `EmailEvent`s, then suppress
 * (`applyEmailEvents` in ./email-events.ts). Adding a provider means adding one `EmailWebhookAdapter`
 * to `ADAPTERS`: a verifier (usually one of those below) and a mapping function. No SDK is needed.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { decodeSigningSecret } from "../env-secrets";

/** A delivery problem reported by a provider. Only permanent bounces and complaints suppress. */
export type EmailEvent = { type: "bounce" | "complaint"; email: string; permanent?: boolean | undefined };

/** The most events one request may carry. */
export const MAX_EVENTS = 1000;

/** Largest request body read by the webhook endpoints (provider notifications are a few KB). */
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

/** How far a signed timestamp may be from the server clock (the Standard Webhooks default). */
export const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

export type Verdict = { ok: true } | { ok: false; status: 401 | 403 };

/** What a verifier sees: the headers, the exact raw body, the configured secrets and the clock. */
export type WebhookRequest = {
  headers: Headers;
  rawBody: string;
  secrets: { EMAIL_WEBHOOK_SECRET: string; EMAIL_WEBHOOK_SIGNING_SECRET: string };
  nowMs: number;
};

export type EmailWebhookAdapter = {
  verify(req: WebhookRequest): Verdict;
  /** The events in a payload; [] for notifications that are not bounces or complaints; null when malformed. */
  map(json: unknown): EmailEvent[] | null;
};

const OK: Verdict = { ok: true };
const UNAUTHORIZED: Verdict = { ok: false, status: 401 };
const FORBIDDEN: Verdict = { ok: false, status: 403 };

const sha256 = (v: string | Buffer) => createHash("sha256").update(v).digest();
/** Compares fixed-length digests, so neither the content nor the length of a secret leaks through timing. */
const sameSecret = (given: string | Buffer, expected: string | Buffer) => timingSafeEqual(sha256(given), sha256(expected));

/** `Authorization: Bearer <secret>`. 403 when no secret is configured (endpoint disabled). */
export function verifyBearer(authorization: string | null, secret: string): Verdict {
  if (!secret) return FORBIDDEN;
  const match = authorization ? /^Bearer\s+(.+)$/i.exec(authorization) : null;
  if (!match?.[1]) return UNAUTHORIZED;
  return sameSecret(match[1], secret) ? OK : FORBIDDEN;
}

/** `Authorization: Basic base64(user:password)` where the password is the secret; the user name is not checked. */
export function verifyBasicPassword(authorization: string | null, secret: string): Verdict {
  if (!secret) return FORBIDDEN;
  const match = authorization ? /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(authorization.trim()) : null;
  if (!match?.[1]) return UNAUTHORIZED;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon < 0) return UNAUTHORIZED;
  return sameSecret(decoded.slice(colon + 1), secret) ? OK : FORBIDDEN;
}

/**
 * Standard Webhooks signature (https://www.standardwebhooks.com, the scheme Svix implements): HMAC-SHA256
 * over `${id}.${timestamp}.${rawBody}`, sent as space-separated `v1,<base64>` entries in `webhook-signature`.
 * The `svix-*` header names are accepted too. Timestamps outside the tolerance are refused; a replay
 * inside it is harmless because suppression is idempotent.
 */
export function verifyStandardWebhook({ headers, rawBody, secrets, nowMs }: WebhookRequest): Verdict {
  const key = decodeSigningSecret(secrets.EMAIL_WEBHOOK_SIGNING_SECRET);
  if (!key) return FORBIDDEN;
  const header = (name: string) => headers.get(`webhook-${name}`) ?? headers.get(`svix-${name}`);
  const id = header("id");
  const timestamp = header("timestamp");
  const signatures = header("signature");
  if (!id || !timestamp || !signatures) return UNAUTHORIZED;
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowMs / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS) return FORBIDDEN;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest();
  for (const entry of signatures.split(" ")) {
    const [version, signature] = entry.split(",", 2);
    if (version === "v1" && signature && sameSecret(Buffer.from(signature, "base64"), expected)) return OK;
  }
  return FORBIDDEN;
}

const address = z.string().trim().min(3).max(320).email();

/** Keeps the well-formed addresses: a provider must not be stuck retrying a payload over one bad recipient. */
function events(type: EmailEvent["type"], emails: unknown[], permanent?: boolean): EmailEvent[] {
  const out: EmailEvent[] = [];
  for (const e of emails) {
    const parsed = address.safeParse(e);
    if (parsed.success) out.push(permanent === undefined ? { type, email: parsed.data } : { type, email: parsed.data, permanent });
  }
  return out.slice(0, MAX_EVENTS);
}

/**
 * Postmark (https://postmarkapp.com/developer/webhooks/bounce-webhook): one record per request.
 * `RecordType: "Bounce"` with `Type` `HardBounce` or `BadEmailAddress` is permanent; other bounce types
 * (`SoftBounce`, `Transient`, `Blocked`, which usually means the sender was refused, ...) are not.
 * `RecordType: "SpamComplaint"` is a complaint. Deliveries, opens, clicks and the rest are ignored.
 */
const postmarkRecord = z.object({ RecordType: z.string(), Type: z.string().optional(), Email: z.unknown().optional() });
const POSTMARK_PERMANENT = new Set(["HardBounce", "BadEmailAddress"]);

export function mapPostmark(json: unknown): EmailEvent[] | null {
  const parsed = postmarkRecord.safeParse(json);
  if (!parsed.success) return null;
  const { RecordType, Type, Email } = parsed.data;
  if (RecordType === "Bounce") return events("bounce", [Email], POSTMARK_PERMANENT.has(Type ?? ""));
  if (RecordType === "SpamComplaint") return events("complaint", [Email]);
  return [];
}

/**
 * Resend (https://resend.com/docs/dashboard/webhooks/event-types), signed with Standard Webhooks.
 * `email.bounced` is permanent only when `data.bounce.type === "Permanent"`; `email.complained` is a
 * complaint. Recipients are in `data.to` (an array, or a string). Other event types are ignored.
 */
const resendEvent = z.object({
  type: z.string(),
  data: z.object({ to: z.union([z.array(z.unknown()), z.string()]).optional(), bounce: z.object({ type: z.string().optional() }).optional() }).optional(),
});

export function mapResend(json: unknown): EmailEvent[] | null {
  const parsed = resendEvent.safeParse(json);
  if (!parsed.success) return null;
  const { type, data } = parsed.data;
  const to = data?.to === undefined ? [] : Array.isArray(data.to) ? data.to : [data.to];
  if (type === "email.bounced") return events("bounce", to, data?.bounce?.type === "Permanent");
  if (type === "email.complained") return events("complaint", to);
  return [];
}

/** Providers with a native endpoint, by URL segment. */
export const ADAPTERS: Record<string, EmailWebhookAdapter> = {
  postmark: { verify: (r) => verifyBasicPassword(r.headers.get("authorization"), r.secrets.EMAIL_WEBHOOK_SECRET), map: mapPostmark },
  resend: { verify: verifyStandardWebhook, map: mapResend },
};

export function emailWebhookAdapter(provider: string): EmailWebhookAdapter | null {
  return Object.hasOwn(ADAPTERS, provider) ? (ADAPTERS[provider] ?? null) : null;
}
