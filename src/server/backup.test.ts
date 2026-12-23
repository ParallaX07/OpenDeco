import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { nextBackupAt, runBackup, startBackups } from "./backup.ts";
import { makeTempDb } from "./db/testDb.ts";
import { policyRepo } from "./gate/policy.ts";
import { log } from "./log.ts";
import { snapshotsRepo } from "./repos/snapshotsRepo.ts";

let t: ReturnType<typeof makeTempDb>;
let root: string;
let dir: string;

beforeEach(() => {
  t = makeTempDb();
  root = mkdtempSync(join(tmpdir(), "deco-backup-"));
  dir = join(root, "backups");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  t.cleanup();
  rmSync(root, { recursive: true, force: true });
});

const now = new Date(2026, 11, 7, 12, 0);
const mode = (path: string) => statSync(path).mode & 0o777;

describe("runBackup", () => {
  it("writes a database copy and the newest read of each kind, private", async () => {
    vi.stubEnv("DECO_PASSWORD", "deco-secret-value");
    vi.stubEnv("SESSION_SECRET", "session-secret-value");
    vi.stubEnv("PANEL_PASSWORD_HASH", "panel-hash-value");
    for (const readAt of [1, 2]) {
      snapshotsRepo.insert(t.db, {
        opcode: 0x401a,
        name: "AUTO_LED_GET",
        json: { readAt },
        readAt,
        firmware: "1.8.2",
      });
    }
    await runBackup(t.db, dir, now);

    expect(readdirSync(dir).sort()).toEqual([
      "deco-panel-2026-12-07.sqlite",
      "snapshot-2026-12-07.json",
    ]);
    expect(mode(dir)).toBe(0o700);
    for (const name of readdirSync(dir)) expect(mode(join(dir, name))).toBe(0o600);

    const copy = new Database(join(dir, "deco-panel-2026-12-07.sqlite"), { readonly: true });
    expect(copy.prepare("SELECT count(*) AS n FROM snapshots").get()).toEqual({ n: 2 });
    copy.close();

    const text = readFileSync(join(dir, "snapshot-2026-12-07.json"), "utf8");
    expect(JSON.parse(text)).toMatchObject({
      exportedAt: now.toISOString(),
      firmware: "1.8.2",
      note: "reference only; never sent to the router",
      reads: [{ name: "AUTO_LED_GET", result: { readAt: 2 } }],
    });
    expect(text).not.toMatch(/deco-secret-value|session-secret-value|panel-hash-value/);
    vi.unstubAllEnvs();
  });

  it("leaves passwords out of the JSON and stops writes in the copy only", async () => {
    snapshotsRepo.insert(t.db, {
      opcode: 0x4009,
      name: "WIRELESS_GET",
      json: { band2_4: { host: { ssid: "aG9tZQ==", password: "d2lmaS1zZWNyZXQ=" } } },
      readAt: 1,
      firmware: "1.8.2",
    });
    await runBackup(t.db, dir, now);

    const text = readFileSync(join(dir, "snapshot-2026-12-07.json"), "utf8");
    expect(text).toContain("aG9tZQ==");
    expect(text).not.toMatch(/password|d2lmaS1zZWNyZXQ/);

    const copy = new Database(join(dir, "deco-panel-2026-12-07.sqlite"), { readonly: true });
    const row = (sql: string) => (copy.prepare(sql).get() as { v: string }).v;
    expect(row("SELECT json AS v FROM snapshots")).toContain("d2lmaS1zZWNyZXQ=");
    expect(row("SELECT value AS v FROM app_settings WHERE key = 'gate.writesStopped'")).toContain(
      "restored from the backup of 2026-12-07",
    );
    copy.close();
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("keeps the newest 14 of each kind and leaves other files", async () => {
    mkdirSync(dir);
    for (let d = 10; d < 30; d++) {
      writeFileSync(join(dir, `deco-panel-2026-11-${d}.sqlite`), "");
      writeFileSync(join(dir, `snapshot-2026-11-${d}.json`), "");
    }
    writeFileSync(join(dir, "notes.txt"), "");
    await runBackup(t.db, dir, now);
    const names = readdirSync(dir);
    expect(names.filter((n) => n.endsWith(".sqlite"))).toHaveLength(14);
    expect(names.filter((n) => n.endsWith(".json"))).toHaveLength(14);
    expect(names).toContain("notes.txt");
    expect(names).toContain("deco-panel-2026-12-07.sqlite");
    expect(names).not.toContain("snapshot-2026-11-16.json");
    expect(names).toContain("snapshot-2026-11-17.json");
  });

  it("logs a failure without throwing and deletes nothing", async () => {
    const error = vi.spyOn(log, "error").mockImplementation(() => {});
    mkdirSync(dir);
    for (let d = 10; d < 30; d++) writeFileSync(join(dir, `deco-panel-2026-11-${d}.sqlite`), "");
    vi.spyOn(t.db.$client, "backup").mockRejectedValue(new Error("disk full"));
    await expect(runBackup(t.db, dir, now)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith("backup failed", expect.any(Error));
    expect(readdirSync(dir).filter((n) => n.endsWith(".sqlite"))).toHaveLength(20);
  });
});

describe("schedule", () => {
  it("takes the next 03:30 on the local clock", () => {
    expect(nextBackupAt(new Date(2026, 11, 7, 1, 0))).toEqual(new Date(2026, 11, 7, 3, 30));
    expect(nextBackupAt(new Date(2026, 11, 7, 3, 30))).toEqual(new Date(2026, 11, 8, 3, 30));
    expect(nextBackupAt(new Date(2026, 11, 31, 4, 0))).toEqual(new Date(2027, 0, 1, 3, 30));
  });

  it("skips the start-up backup when today's exists, then runs nightly until stopped", () => {
    vi.useFakeTimers({ now });
    const backup = vi.spyOn(t.db.$client, "backup").mockReturnValue(new Promise(() => {}));
    mkdirSync(dir);
    writeFileSync(join(dir, "deco-panel-2026-12-07.sqlite"), "");
    const stop = startBackups(t.db, dir);
    expect(backup).not.toHaveBeenCalled();
    vi.advanceTimersByTime(nextBackupAt(now).getTime() - now.getTime());
    expect(backup).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, "snapshot-2026-12-08.json"))).toBe(true);
    stop();
    vi.advanceTimersByTime(48 * 60 * 60_000);
    expect(backup).toHaveBeenCalledTimes(1);
  });

  it("backs up at start when today's copy is missing", () => {
    const backup = vi.spyOn(t.db.$client, "backup").mockReturnValue(new Promise(() => {}));
    startBackups(t.db, dir, () => now)();
    expect(backup).toHaveBeenCalledTimes(1);
  });
});
