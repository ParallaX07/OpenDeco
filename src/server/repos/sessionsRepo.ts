import { eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { sessions } from "../db/schema.ts";

export type PanelSession = typeof sessions.$inferSelect;

// Panel login sessions. `id` is a keyed hash of the cookie token, never the token.
export const sessionsRepo = {
  create(db: Db, row: PanelSession): void {
    db.insert(sessions).values(row).run();
  },

  get(db: Db, id: string): PanelSession | undefined {
    return db.select().from(sessions).where(eq(sessions.id, id)).get();
  },

  touch(db: Db, id: string, lastSeenAt: number, expiresAt: number): void {
    db.update(sessions).set({ lastSeenAt, expiresAt }).where(eq(sessions.id, id)).run();
  },

  remove(db: Db, id: string): void {
    db.delete(sessions).where(eq(sessions.id, id)).run();
  },
};
