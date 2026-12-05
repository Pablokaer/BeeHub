import { createCipheriv, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Obviously fake keys: all zeros (the key being rotated out) and the bytes of the text "test-only" (the new one).
const OLD_KEY = Buffer.alloc(32);
const NEW_KEY = Buffer.from("test-only".padEnd(32, "-"));
const keys = vi.hoisted(() => ({ TWO_FACTOR_ENCRYPTION_KEY: "", TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS: "" }));
vi.mock("@/server/env", async (orig) => {
  const real = await orig<typeof import("@/server/env")>();
  return { ...real, env: () => ({ ...real.env(), ...keys }) };
});

import { db } from "@/server/db";
import { getTwoFactorStatus, reencryptTwoFactorSecrets } from "@/server/auth/two-factor";
import { keyId, secretBox } from "@/server/security/secret-box";
import { createUser, resetDb, type TestUser } from "../helpers";

const SEED = "JBSWY3DPEHPK3PXP";
const context = (userId: string) => `two-factor:${userId}`;

function useKeys(current: Buffer, previous: Buffer | null = null) {
  keys.TWO_FACTOR_ENCRYPTION_KEY = current.toString("base64");
  keys.TWO_FACTOR_ENCRYPTION_KEY_PREVIOUS = previous ? previous.toString("base64") : "";
}

function sealV1(key: Buffer, plaintext: string, ctx: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(ctx));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

const secretOf = async (u: TestUser) => (await db.twoFactor.findUniqueOrThrow({ where: { userId: u.id } })).secret;
const rotationAudits = () => db.auditLog.findMany({ where: { action: "security.two_factor_key_rotated" } });

describe("two-factor key rotation", () => {
  let legacy: TestUser, underOld: TestUser, underNew: TestUser, unreadable: TestUser;

  beforeEach(async () => {
    await resetDb();
    [legacy, underOld, underNew, unreadable] = [await createUser(), await createUser(), await createUser(), await createUser()];
    const enabledAt = new Date();
    await db.twoFactor.createMany({
      data: [
        { userId: legacy.id, secret: sealV1(OLD_KEY, SEED, context(legacy.id)), enabledAt: null },
        { userId: underOld.id, secret: secretBox({ current: OLD_KEY }).encrypt(SEED, context(underOld.id)), enabledAt },
        { userId: underNew.id, secret: secretBox({ current: NEW_KEY }).encrypt(SEED, context(underNew.id)), enabledAt },
        // Sealed for another user's context: no key opens it here.
        { userId: unreadable.id, secret: secretBox({ current: OLD_KEY }).encrypt(SEED, context(legacy.id)), enabledAt },
      ],
    });
    useKeys(NEW_KEY, OLD_KEY);
  });

  it("reads secrets under the previous key while it is configured", async () => {
    expect((await getTwoFactorStatus(legacy)).pending?.secret).toBe(SEED);
  });

  it("dry run counts without writing", async () => {
    const before = await secretOf(underOld);
    const summary = await reencryptTwoFactorSecrets({ dryRun: true });
    expect(summary).toEqual({ scanned: 4, reencrypted: 2, current: 1, changed: 0, failed: 1, failedUserIds: [unreadable.id] });
    expect(await secretOf(underOld)).toBe(before);
    expect(await rotationAudits()).toHaveLength(0);
  });

  it("re-encrypts every readable secret under the current key, audited, and is idempotent", async () => {
    const untouched = await secretOf(underNew);
    const summary = await reencryptTwoFactorSecrets({ operator: "ops", batchSize: 1 });
    expect(summary).toEqual({ scanned: 4, reencrypted: 2, current: 1, changed: 0, failed: 1, failedUserIds: [unreadable.id] });

    const rotated = secretBox({ current: NEW_KEY });
    for (const u of [legacy, underOld]) {
      const sealed = await secretOf(u);
      expect(sealed.startsWith(`v2.${keyId(NEW_KEY)}.`)).toBe(true);
      expect(rotated.decrypt(sealed, context(u.id))).toBe(SEED);
    }
    expect(await secretOf(underNew)).toBe(untouched);

    const audits = await rotationAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({ operator: "ops", scanned: 4, reencrypted: 2, failed: 1 });

    const again = await reencryptTwoFactorSecrets();
    expect(again).toMatchObject({ reencrypted: 0, current: 3, failed: 1 });
    expect(await rotationAudits()).toHaveLength(1);

    // With the previous key removed, the app still reads every re-encrypted secret.
    useKeys(NEW_KEY);
    expect((await getTwoFactorStatus(legacy)).pending?.secret).toBe(SEED);
  });

  it("does not overwrite a secret that changed after it was read", async () => {
    // Read the rows, then let the member re-enrol (new secret) before the job writes.
    const stale = await db.twoFactor.findMany({ select: { userId: true, secret: true }, orderBy: { userId: "asc" } });
    const fresh = secretBox({ current: NEW_KEY }).encrypt("NEWSEEDNEWSEED22", context(underOld.id));
    const findMany = vi.spyOn(db.twoFactor, "findMany").mockResolvedValueOnce(stale as never).mockResolvedValueOnce([] as never);
    await db.twoFactor.update({ where: { userId: underOld.id }, data: { secret: fresh } });
    try {
      const summary = await reencryptTwoFactorSecrets();
      expect(summary).toMatchObject({ reencrypted: 1, changed: 1, failed: 1 });
    } finally {
      findMany.mockRestore();
    }
    expect(await secretOf(underOld)).toBe(fresh);
  });
});
