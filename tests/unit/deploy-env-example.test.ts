import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseEnv } from "@/server/env";

// deploy/.env.production.example must stay in step with the start-up validation (src/server/env.ts and
// src/server/env-secrets.ts) and with the ${...} settings of deploy/docker-compose.prod.yml (docs/deploy/vps.md).
const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const example = read("deploy/.env.production.example");

/** KEY=VALUE lines that are set (not commented out), read like Compose's env_file: values are literal. */
function setValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

/** Every variable named in a KEY= line, set or commented out (`# KEY=`). */
function mentioned(text: string): Set<string> {
  return new Set([...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!));
}

const KEY_32 = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 13 + 7) % 256)).toString("base64");

describe("deploy/.env.production.example", () => {
  it("lists every variable the app validates, except those the images set or production refuses", () => {
    const schemaBlock = read("src/server/env.ts").split("const schema = z.object({")[1]!.split("\n});")[0]!;
    const schemaKeys = [...schemaBlock.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]!);
    expect(schemaKeys).toContain("DATABASE_URL");
    // Set by the images (NODE_ENV, UPLOAD_DIR), or for tests and local development only, which the example
    // names in its "Do NOT set" note.
    const notListed = new Set(["NODE_ENV", "UPLOAD_DIR", "MAIL_TRANSPORT", "MAIL_STORE_BODIES", "SCRYPT_FAST", "JOBS_INLINE"]);
    const keys = mentioned(example);
    const missing = schemaKeys.filter((k) => !notListed.has(k) && !keys.has(k));
    expect(missing).toEqual([]);
    // Checked at start-up outside the schema (env-secrets.ts).
    expect(keys.has("CSP_REPORT_ONLY")).toBe(true);
    for (const k of notListed) expect(setValues(example)[k], k).toBeUndefined();
  });

  it("passes the production start-up checks once the empty required values are filled in", () => {
    const values = setValues(example);
    // Left empty in the template on purpose, so the app refuses to start until the operator fills them in.
    expect(() => parseEnv({ ...values, NODE_ENV: "production" } as unknown as NodeJS.ProcessEnv)).toThrow(/Invalid environment configuration/);
    const filled = {
      ...values,
      NODE_ENV: "production",
      TWO_FACTOR_ENCRYPTION_KEY: KEY_32,
      SMTP_URL: "smtps://user:pass@smtp.provider.net:465",
      MAIL_FROM: "BeeHub <no-reply@mail.beehub.app>",
      SUPPORT_EMAIL: "support@beehub.app",
      UNSUBSCRIBE_SECRET: "Vq3kP9xZr7LmN2bTy6HwC4dFs8JgE1aU",
    } as unknown as NodeJS.ProcessEnv;
    const env = parseEnv(filled);
    expect(env.APP_URL.startsWith("https://")).toBe(true);
    expect(env.TRUSTED_PROXY_HOPS).toBe(1); // Caddy, the one proxy in front of the app
    expect(env.STORAGE_DRIVER).toBe("local");
  });

  it("names every setting docker-compose.prod.yml interpolates", () => {
    const compose = read("deploy/docker-compose.prod.yml");
    const keys = mentioned(example);
    // IMAGE_TAG comes from deploy.sh for every run, never from the file. A doubled $ escapes a variable the
    // container itself expands (the db health check), so the lookbehind skips it.
    const vars = new Set([...compose.matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)(:?[?-][^}]*)?\}/g)].map((m) => m[1]!));
    vars.delete("IMAGE_TAG");
    vars.delete("POSTGRES_DB"); // defaults to collab_hub
    expect([...vars].filter((v) => !keys.has(v))).toEqual([]);
  });

  it("keeps the migration and bundled Postgres secrets out of the app's env file", () => {
    const values = setValues(example);
    for (const k of ["MIGRATION_DATABASE_URL", "POSTGRES_PASSWORD", "BEEHUB_MIGRATOR_PASSWORD", "BEEHUB_APP_PASSWORD"]) {
      expect(values[k], k).toBeUndefined();
    }
    expect(setValues(read("deploy/.env.migrate.example"))).toHaveProperty("MIGRATION_DATABASE_URL");
    expect(Object.keys(setValues(read("deploy/.env.postgres.example")))).toEqual(
      expect.arrayContaining(["POSTGRES_PASSWORD", "BEEHUB_MIGRATOR_PASSWORD", "BEEHUB_APP_PASSWORD"]),
    );
  });
});
