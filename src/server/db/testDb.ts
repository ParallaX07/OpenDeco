import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, openDb, type Db } from "./client.ts";

export const MIGRATIONS_DIR = join(import.meta.dirname, "../../../drizzle");

// A migrated SQLite file in a fresh temp dir, for tests. Call cleanup() after.
export function makeTempDb() {
  const dir = mkdtempSync(join(tmpdir(), "deco-panel-test-"));
  const db = openDb(dir, MIGRATIONS_DIR);
  // Every handle opened here, so cleanup() can close them all (Windows will not
  // delete a file that is still open).
  const opened: Db[] = [db];
  return {
    db,
    dir,
    reopen(): Db {
      closeDb(db);
      const next = openDb(dir, MIGRATIONS_DIR);
      opened.push(next);
      return next;
    },
    cleanup(open?: Db) {
      for (const d of open ? [...opened, open] : opened) {
        try {
          closeDb(d);
        } catch {
          // already closed
        }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
