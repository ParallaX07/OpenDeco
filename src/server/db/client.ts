import { mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "./schema.ts";

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export const DB_FILE = "deco-panel.db";

// Fake and live data never share a file: a snapshot or job made against the
// fake Deco must never be restored onto the real one.
export const dbFileFor = (mode: "fake" | "live") =>
  mode === "live" ? DB_FILE : "deco-panel.fake.db";

// Opens `$dataDir/<file>` (deco-panel.db by default) (creating the folder), turns on WAL and
// foreign keys, and applies pending migrations.
export function openDb(dataDir: string, migrationsDir: string, file = DB_FILE): Db {
  mkdirSync(dataDir, { recursive: true });
  const sqlite = new Database(join(dataDir, file));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: migrationsDir });
  return db;
}

export function closeDb(db: Db): void {
  db.$client.close();
}
