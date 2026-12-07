import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "./testDb.ts";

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
    expect(count.n).toBe(1);
  });
});
