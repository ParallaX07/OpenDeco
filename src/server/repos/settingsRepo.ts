import { eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { appSettings } from "../db/schema.ts";

export const settingsRepo = {
  // Returns the parsed JSON value, or undefined when the key is unset.
  get(db: Db, key: string): unknown {
    const row = db.select().from(appSettings).where(eq(appSettings.key, key)).get();
    return row ? JSON.parse(row.value) : undefined;
  },

  set(db: Db, key: string, value: unknown, now: number): void {
    const values = { key, value: JSON.stringify(value), updatedAt: now };
    db.insert(appSettings)
      .values(values)
      .onConflictDoUpdate({ target: appSettings.key, set: values })
      .run();
  },

  remove(db: Db, key: string): void {
    db.delete(appSettings).where(eq(appSettings.key, key)).run();
  },
};
