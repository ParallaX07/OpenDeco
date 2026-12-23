import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { snapshots } from "../db/schema.ts";
import { stripSnapshotSecrets } from "../gate/snapshotSecrets.ts";
import { limits } from "../limits.ts";

export type SnapshotRow = {
  id: number;
  opcode: number;
  name: string;
  // The `result` of the read, exactly as the router sent it.
  json: unknown;
  readAt: number;
  firmware: string | null;
};

export type NewSnapshot = Omit<SnapshotRow, "id">;

export const snapshotsRepo = {
  // Stores one read. `json` is the result as the router sent it, minus the
  // secrets stripSnapshotSecrets drops (every caller, live:snapshot included):
  // it is the write gate's undo data. Returns the row id.
  insert(db: Db, snapshot: NewSnapshot): number {
    const row = db
      .insert(snapshots)
      .values({ ...snapshot, json: JSON.stringify(stripSnapshotSecrets(snapshot.json)) })
      .returning({ id: snapshots.id })
      .get();
    return row.id;
  },

  get(db: Db, id: number): SnapshotRow | undefined {
    const row = db.select().from(snapshots).where(eq(snapshots.id, id)).get();
    return row && { ...row, json: JSON.parse(row.json) };
  },

  // The newest snapshot of an opcode.
  latest(db: Db, opcode: number): SnapshotRow | undefined {
    const row = db
      .select()
      .from(snapshots)
      .where(eq(snapshots.opcode, opcode))
      .orderBy(desc(snapshots.readAt), desc(snapshots.id))
      .limit(1)
      .get();
    return row && { ...row, json: JSON.parse(row.json) };
  },

  // The newest snapshot of an opcode whose json passes `keep`, looking back at
  // most `scan` snapshots.
  latestWhere(
    db: Db,
    opcode: number,
    keep: (json: unknown) => boolean,
    scan = limits.snapshotSeedScan,
  ): SnapshotRow | undefined {
    return db
      .select()
      .from(snapshots)
      .where(eq(snapshots.opcode, opcode))
      .orderBy(desc(snapshots.readAt), desc(snapshots.id))
      .limit(scan)
      .all()
      .map((row) => ({ ...row, json: JSON.parse(row.json) as unknown }))
      .find((row) => keep(row.json));
  },

  // The newest snapshot of every read ever stored, by name.
  latestPerRead(db: Db): SnapshotRow[] {
    return db
      .selectDistinct({ opcode: snapshots.opcode })
      .from(snapshots)
      .all()
      .map(({ opcode }) => snapshotsRepo.latest(db, opcode)!)
      .sort((a, b) => a.name.localeCompare(b.name));
  },

  list(db: Db, opcode: number): SnapshotRow[] {
    return db
      .select()
      .from(snapshots)
      .where(eq(snapshots.opcode, opcode))
      .orderBy(desc(snapshots.readAt), desc(snapshots.id))
      .all()
      .map((row) => ({ ...row, json: JSON.parse(row.json) }));
  },
};
