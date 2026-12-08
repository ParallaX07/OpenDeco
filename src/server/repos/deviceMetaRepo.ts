// Local-only alias, notes and tags per client. The key is a hash of the MAC,
// never the MAC itself. Nothing here is ever sent to the Deco.

import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { macKey } from "../../shared/mac.ts";
import type { DeviceMeta } from "../../shared/schemas/clients.ts";
import type { Db } from "../db/client.ts";
import { deviceMeta } from "../db/schema.ts";

// ceiling: an unsalted SHA-256 of a 48-bit address can be brute-forced, so this
// only keeps raw MACs out of the table. Salting with a secret would orphan every
// row when the secret rotates; revisit if the database file is ever shared.
export const macHash = (mac: string): string =>
  createHash("sha256").update(macKey(mac)).digest("hex");

const empty = (m: DeviceMeta) =>
  m.alias === null && m.notes === null && m.tags.length === 0 && !m.protected;

export const deviceMetaRepo = {
  get(db: Db, mac: string): DeviceMeta | undefined {
    const row = db
      .select()
      .from(deviceMeta)
      .where(eq(deviceMeta.macHash, macHash(mac)))
      .get();
    if (!row) return undefined;
    return {
      alias: row.alias,
      notes: row.notes,
      tags: row.tags ? JSON.parse(row.tags) : [],
      protected: row.protected,
    };
  },

  isProtected(db: Db, mac: string): boolean {
    return this.get(db, mac)?.protected === true;
  },

  // An all-empty value deletes the row.
  set(db: Db, mac: string, meta: DeviceMeta, now: number): void {
    const key = macHash(mac);
    if (empty(meta)) {
      db.delete(deviceMeta).where(eq(deviceMeta.macHash, key)).run();
      return;
    }
    const values = {
      macHash: key,
      alias: meta.alias,
      notes: meta.notes,
      tags: meta.tags.length > 0 ? JSON.stringify(meta.tags) : null,
      protected: meta.protected,
      updatedAt: now,
    };
    db.insert(deviceMeta)
      .values(values)
      .onConflictDoUpdate({ target: deviceMeta.macHash, set: values })
      .run();
  },
};
