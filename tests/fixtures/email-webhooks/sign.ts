import { createHmac } from "node:crypto";

/** An obviously fake Standard Webhooks secret, built at runtime so no secret-looking literal is committed. */
export const FAKE_SIGNING_SECRET = `whsec_${Buffer.from("fake-signing-key-for-tests-only!").toString("base64")}`;

/** The headers a Standard Webhooks (Svix) sender attaches to `body`. */
export function signedHeaders(body: string, { secret = FAKE_SIGNING_SECRET, id = "msg_test_1", timestamp = Math.floor(Date.now() / 1000), prefix = "svix" } = {}) {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return { [`${prefix}-id`]: id, [`${prefix}-timestamp`]: String(timestamp), [`${prefix}-signature`]: `v1,${signature}` };
}
