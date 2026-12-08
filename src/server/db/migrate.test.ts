import { afterEach, describe, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { DB_FILE, closeDb, dbFileFor, openDb } from "./client.ts";
import { MIGRATIONS_DIR, makeTempDb } from "./testDb.ts";

const EXPECTED_TABLES = [
  "app_settings",
  "audit_log",
  "device_meta",
  "events",
  "login_lock",
  "sessions",
  "snapshots",
  "write_jobs",
];

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

describe("migrations", () => {
  it("apply to an empty DB file: all tables exist, WAL and foreign keys are on", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const sqlite = t.db.$client;
    const tables = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%sqlite_%' AND name NOT LIKE '__drizzle%'",
      )
      .all()
      .map((r) => (r as { name: string }).name)
      .sort();
    expect(tables).toEqual(EXPECTED_TABLES);
    expect(sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("are idempotent when the DB is opened again", () => {
    const t = makeTempDb();
    const reopened = t.reopen();
    cleanup = () => t.cleanup(reopened);
    const count = reopened.$client
      .prepare("SELECT count(*) AS n FROM __drizzle_migrations")
      .get() as { n: number };
    expect(count.n).toBe(2); // one row per migration file
  });

  it("keeps fake and live data in separate files", () => {
    expect(dbFileFor("fake")).not.toBe(dbFileFor("live"));
    expect(dbFileFor("live")).toBe(DB_FILE);
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const fakeDb = openDb(t.dir, MIGRATIONS_DIR, dbFileFor("fake"));
    fakeDb.$client.exec("INSERT INTO app_settings VALUES ('k','1',1)");
    const liveDb = openDb(t.dir, MIGRATIONS_DIR, dbFileFor("live"));
    expect(liveDb.$client.prepare("SELECT count(*) AS n FROM app_settings").get()).toEqual({
      n: 0,
    });
    closeDb(fakeDb);
    closeDb(liveDb);
  });

  it("the server and `vp dev` both open the DB file chosen by the mode", () => {
    for (const file of ["../index.ts", "../../../vite.config.ts"]) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(text, file).toMatch(/openDb\([^)]*dbFileFor\(env\.DECO_MODE\)/);
    }
  });
});
