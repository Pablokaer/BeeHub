import "server-only";
import { db } from "../db";

/** Suppression keys are the trimmed, lowercased address. */
export const normalizeAddress = (address: string) => address.trim().toLowerCase();

export async function isSuppressed(address: string): Promise<boolean> {
  const row = await db.emailSuppression.findUnique({ where: { address: normalizeAddress(address) }, select: { id: true } });
  return row !== null;
}

/** Idempotent: an address already on the list keeps its original reason and source. */
export async function suppressAddress(address: string, reason: "BOUNCE" | "COMPLAINT" | "MANUAL", source: string) {
  await db.emailSuppression.upsert({
    where: { address: normalizeAddress(address) },
    create: { address: normalizeAddress(address), reason, source },
    update: {},
  });
}
