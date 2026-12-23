// Nightly copies of the database and, beside each, the newest router reads the panel holds
// (cached, or saved before a write) as JSON: a reference for putting settings back by hand.
// Nothing here reads from or is sent to the router.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { Db } from "./db/client.ts";
import * as schema from "./db/schema.ts";
import { getEntry } from "./deco/registry.ts";
import type { ReadsCache } from "./features/reads.ts";
import { policyRepo } from "./gate/policy.ts";
import { stripPasswords, stripSnapshotSecrets } from "./gate/snapshotSecrets.ts";
import { limits } from "./limits.ts";
import { log } from "./log.ts";
import { snapshotsRepo } from "./repos/snapshotsRepo.ts";
import { writeJobsRepo } from "./repos/writeJobsRepo.ts";

const pad = (n: number) => String(n).padStart(2, "0");
// Local date of the server's TZ.
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const KINDS = [/^deco-panel-\d{4}-\d{2}-\d{2}\.sqlite$/, /^snapshot-\d{4}-\d{2}-\d{2}\.json$/];

const sqliteFile = (dir: string, now: Date) => join(dir, `deco-panel-${day(now)}.sqlite`);

type CachedReads = () => ReturnType<ReadsCache["cached"]>;
const noCache: CachedReads = () => [];

function snapshotJson(db: Db, now: Date, cached: CachedReads): string {
  const stored = snapshotsRepo.latestPerRead(db);
  const firmware = stored.reduce<(typeof stored)[number] | undefined>(
    (a, b) => (a && a.readAt >= b.readAt ? a : b),
    undefined,
  )?.firmware;
  const reads = new Map(
    stored.map(({ name, opcode, readAt, firmware, json }) => [
      name,
      { name, opcode, source: "snapshot", readAt, firmware, result: json },
    ]),
  );
  // Per read, the newer of the two. A cached read does not record the firmware.
  for (const { name, value, readAt } of cached()) {
    const opcode = getEntry(name)?.opcode;
    if (opcode === undefined || (reads.get(name)?.readAt ?? -Infinity) >= readAt) continue;
    reads.set(name, { name, opcode, source: "cache", readAt, firmware: null, result: value });
  }
  return JSON.stringify(
    {
      exportedAt: now.toISOString(),
      firmware: firmware ?? null,
      note: "reference only; never sent to the router",
      reads: [...reads.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((r) => ({
          ...r,
          readAt: new Date(r.readAt).toISOString(),
          // No passwords (Wi-Fi, PPPoE) in the readable export; the .sqlite copy keeps
          // those of the snapshots.
          result: stripPasswords(stripSnapshotSecrets(r.result)),
        })),
    },
    null,
    2,
  );
}

// A restored database is an old state: it may predate a writes-stopped flag or a login
// lock. So the copy (never the live database) starts with writes stopped.
function stopWritesIn(file: string, now: Date): void {
  const sqlite = new Database(file);
  try {
    const copy: Db = drizzle(sqlite, { schema });
    const earlier = policyRepo.stopped(copy);
    const why = `restored from the backup of ${day(now)}: check the Deco's settings, then clear the stop`;
    policyRepo.stop(copy, {
      reason: earlier ? `${why} (stopped then already: ${earlier.reason})` : why,
      jobId: writeJobsRepo.latestId(copy),
      at: now.getTime(),
    });
  } finally {
    sqlite.close();
  }
}

// A half-written copy left by a process killed mid-backup.
const STALE =
  /^(deco-panel-\d{4}-\d{2}-\d{2}\.sqlite\.tmp(-journal|-wal|-shm)?|snapshot-\d{4}-\d{2}-\d{2}\.json\.tmp)$/;

// Keeps the newest backupKeep of each kind and drops stale .tmp files. Other files in the
// folder are left alone.
function prune(dir: string): void {
  const names = readdirSync(dir);
  for (const name of names.filter((n) => STALE.test(n))) rmSync(join(dir, name), { force: true });
  for (const kind of KINDS) {
    // The date in the name sorts as text.
    const old = names.filter((n) => kind.test(n)).sort();
    for (const name of old.slice(0, -limits.backupKeep)) rmSync(join(dir, name));
  }
}

// Never throws: a failed backup is logged and the next night tries again.
export async function runBackup(
  db: Db,
  dir: string,
  now = new Date(),
  cached = noCache,
): Promise<void> {
  const json = join(dir, `snapshot-${day(now)}.json`);
  const sqlite = sqliteFile(dir, now);
  // Written beside the target and renamed, so a file with a final name is always whole.
  const jsonTmp = `${json}.tmp`;
  const sqliteTmp = `${sqlite}.tmp`;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    for (const tmp of [jsonTmp, sqliteTmp]) rmSync(tmp, { force: true });
    writeFileSync(jsonTmp, snapshotJson(db, now, cached), { mode: 0o600 });
    renameSync(jsonTmp, json);
    // The .sqlite goes last: its presence is what says today's backup is done.
    await db.$client.backup(sqliteTmp);
    chmodSync(sqliteTmp, 0o600);
    stopWritesIn(sqliteTmp, now);
    renameSync(sqliteTmp, sqlite);
    prune(dir);
    log.info("backup written", sqlite);
  } catch (err) {
    log.error("backup failed", err);
    for (const tmp of [jsonTmp, sqliteTmp]) rmSync(tmp, { force: true, recursive: true });
  } finally {
    // The copy filled SQLite's page cache (about 5 MB with a month of history); give it back,
    // so a nightly backup does not raise the idle footprint.
    db.$client.pragma("shrink_memory");
  }
}

// The next backupHour:backupMinute after `now`, on the local clock. Worked out from the
// calendar each time, so a DST change does not shift it.
export function nextBackupAt(now: Date): Date {
  const at = (days: number) =>
    new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + days,
      limits.backupHour,
      limits.backupMinute,
    );
  const today = at(0);
  return today > now ? today : at(1);
}

// Backs up now if today's copy is missing, then every night. Returns the stop function.
export function startBackups(
  db: Db,
  dir: string,
  cached = noCache,
  clock = () => new Date(),
): () => void {
  let timer: NodeJS.Timeout;
  const schedule = () => {
    const now = clock();
    timer = setTimeout(
      () => {
        void runBackup(db, dir, clock(), cached);
        schedule();
      },
      nextBackupAt(now).getTime() - now.getTime(),
    );
    timer.unref();
  };
  if (!existsSync(sqliteFile(dir, clock()))) void runBackup(db, dir, clock(), cached);
  schedule();
  return () => clearTimeout(timer);
}
