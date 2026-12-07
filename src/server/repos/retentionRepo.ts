import { lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { events, snapshots } from "../db/schema.ts";
import { limits } from "../limits.ts";

export const retentionRepo = {
  // Deletes snapshots and events older than their retention. `now` is epoch ms.
  sweep(db: Db, now: number): { snapshots: number; events: number } {
    const s = db
      .delete(snapshots)
      .where(lt(snapshots.readAt, now - limits.snapshotRetentionMs))
      .run();
    const e = db
      .delete(events)
      .where(lt(events.at, now - limits.eventRetentionMs))
      .run();
    return { snapshots: s.changes, events: e.changes };
  },
};
