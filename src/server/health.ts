import "server-only";
import { db } from "./db";

/** True when the database answers a trivial query. */
export async function databaseReachable() {
  try {
    await db.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
