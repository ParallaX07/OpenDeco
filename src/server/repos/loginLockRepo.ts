import { eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { loginLock } from "../db/schema.ts";

const ROW_ID = 1;
// The "a login is in progress" marker: a second row, written before the password is sent and
// removed once the Deco answers. One left behind means the answer was never seen.
const ATTEMPT_ID = 2;

const STOPPED = "the panel stopped during a login; re-enter the password to try again";

export type LoginLock = { locked: boolean; reason: string | null; lockedAt: number | null };

// A lock that could not be saved still holds for as long as the process lives.
const latched = new WeakMap<Db, LoginLock>();
// Markers belonging to a login this process is making right now: not a lock (yet).
const inFlight = new WeakSet<Db>();

const row = (db: Db, id: number) => db.select().from(loginLock).where(eq(loginLock.id, id)).get();

function upsert(db: Db, id: number, reason: string, now: number): void {
  const values = { id, locked: true, reason, lockedAt: now };
  db.insert(loginLock)
    .values(values)
    .onConflictDoUpdate({ target: loginLock.id, set: values })
    .run();
}

export const loginLockRepo = {
  get(db: Db): LoginLock {
    const held = latched.get(db);
    if (held) return held;
    const lock = row(db, ROW_ID);
    if (lock?.locked) return { locked: true, reason: lock.reason, lockedAt: lock.lockedAt };
    // inFlight is per process: another process on this database (a live script while a
    // panel runs) sees this login's marker as a lock until it ends. Fails closed.
    const left = inFlight.has(db) ? undefined : row(db, ATTEMPT_ID);
    return left
      ? { locked: true, reason: STOPPED, lockedAt: left.lockedAt }
      : { locked: false, reason: null, lockedAt: null };
  },

  // Latches in memory first: throws if the lock could not be saved, and holds anyway.
  set(db: Db, reason: string, now: number): void {
    latched.set(db, { locked: true, reason, lockedAt: now });
    upsert(db, ROW_ID, reason, now);
    latched.delete(db); // saved: the row is the lock from here
  },

  // Call before the password is sent, and send nothing if this throws.
  beginAttempt(db: Db, now: number): void {
    upsert(db, ATTEMPT_ID, STOPPED, now);
    inFlight.add(db);
  },

  // The Deco answered. If the marker cannot be removed it locks the next start.
  endAttempt(db: Db): void {
    db.delete(loginLock).where(eq(loginLock.id, ATTEMPT_ID)).run();
    inFlight.delete(db);
  },

  // The user re-entered the password: lock, marker and latch all go.
  clear(db: Db): void {
    db.delete(loginLock).run();
    latched.delete(db);
  },
};
