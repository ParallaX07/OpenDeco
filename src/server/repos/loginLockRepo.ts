import { eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { loginLock } from "../db/schema.ts";

const ROW_ID = 1;

export type LoginLock = { locked: boolean; reason: string | null; lockedAt: number | null };

export const loginLockRepo = {
  get(db: Db): LoginLock {
    const row = db.select().from(loginLock).where(eq(loginLock.id, ROW_ID)).get();
    return row
      ? { locked: row.locked, reason: row.reason, lockedAt: row.lockedAt }
      : { locked: false, reason: null, lockedAt: null };
  },

  set(db: Db, reason: string, now: number): void {
    const values = { id: ROW_ID, locked: true, reason, lockedAt: now };
    db.insert(loginLock)
      .values(values)
      .onConflictDoUpdate({ target: loginLock.id, set: values })
      .run();
  },

  clear(db: Db): void {
    db.delete(loginLock).where(eq(loginLock.id, ROW_ID)).run();
  },
};
