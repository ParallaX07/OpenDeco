import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, openDb, type Db } from "./client.ts";

export const MIGRATIONS_DIR = join(import.meta.dirname, "../../../drizzle");

// A migrated SQLite file in a fresh temp dir, for tests. Call cleanup() after.
export function makeTempDb() {
  const dir = mkdtempSync(join(tmpdir(), "deco-panel-test-"));
  const db = openDb(dir, MIGRATIONS_DIR);
  return {
    db,
    dir,
    reopen(): Db {
      closeDb(db);
      return openDb(dir, MIGRATIONS_DIR);
    },
    cleanup(open: Db = db) {
      try {
        closeDb(open);
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
