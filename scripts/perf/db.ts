// SQLite: indexes, journal mode, the query plan of every hot repo query (the SQL the
// repos really prepare), growth, and the cost of a month of history. vp run perf:db
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, DB_FILE, openDb } from "../../src/server/db/client.ts";
import { loadFixtures } from "../../src/server/deco/fake/fixtures.ts";
import { getEntry, REGISTRY } from "../../src/server/deco/registry.ts";
import { readHistory } from "../../src/server/features/diagnostics/history.ts";
import { limits } from "../../src/server/limits.ts";
import { auditRepo } from "../../src/server/repos/auditRepo.ts";
import { deviceMetaRepo } from "../../src/server/repos/deviceMetaRepo.ts";
import { diagSamplesRepo } from "../../src/server/repos/diagSamplesRepo.ts";
import { retentionRepo } from "../../src/server/repos/retentionRepo.ts";
import { schedulesRepo } from "../../src/server/repos/schedulesRepo.ts";
import { sessionsRepo } from "../../src/server/repos/sessionsRepo.ts";
import { settingsRepo } from "../../src/server/repos/settingsRepo.ts";
import { snapshotsRepo } from "../../src/server/repos/snapshotsRepo.ts";
import { speedTestsRepo } from "../../src/server/repos/speedTestsRepo.ts";
import { writeJobsRepo } from "../../src/server/repos/writeJobsRepo.ts";
import { percentile, ROOT, round, save } from "./lib.ts";

const dir = mkdtempSync(join(tmpdir(), "deco-perf-db-"));
const db = openDb(dir, join(ROOT, "drizzle"));
const sqlite = db.$client;
const prepare = sqlite.prepare.bind(sqlite);
const journalMode = sqlite.pragma("journal_mode", { simple: true });
const synchronous = sqlite.pragma("synchronous", { simple: true });
const indexes = prepare(
  "select tbl_name as tableName, name, sql from sqlite_master where type = 'index'",
).all();

let label = "";
const seen = new Map<string, string>();
sqlite.prepare = ((sql: string) => {
  if (label && !seen.has(sql)) seen.set(sql, label);
  return prepare(sql);
}) as typeof sqlite.prepare;
const now = Date.now();
const calls: Record<string, () => unknown> = {
  "writeJobs.get": () => writeJobsRepo.get(db, 1),
  "writeJobs.latestId": () => writeJobsRepo.latestId(db),
  "writeJobs.listAfter": () => writeJobsRepo.listAfter(db, 1),
  "writeJobs.anyActive": () => writeJobsRepo.anyActive(db),
  "writeJobs.listRollbackPending": () => writeJobsRepo.listRollbackPending(db),
  "writeJobs.listByStates": () => writeJobsRepo.listByStates(db, ["queued"]),
  "audit.list": () => auditRepo.list(db, { limit: limits.auditListMax, before: 1000 }),
  "audit.lastAfter": () => auditRepo.lastAfter(db, 1, "ok"),
  "diagSamples.range": () => diagSamplesRepo.range(db, 0, now),
  "snapshots.get": () => snapshotsRepo.get(db, 1),
  "snapshots.latest": () => snapshotsRepo.latest(db, 1),
  "snapshots.latestWhere": () => snapshotsRepo.latestWhere(db, 1, () => true),
  "snapshots.list": () => snapshotsRepo.list(db, 1),
  "speedTests.recent": () => speedTestsRepo.recent(db, limits.speedTestListMax),
  "sessions.get": () => sessionsRepo.get(db, "x"),
  "settings.get": () => settingsRepo.get(db, "x"),
  "deviceMeta.get": () => deviceMetaRepo.get(db, "00-00-00-00-00-00"),
  "schedules.list": () => schedulesRepo.list(db),
  "schedules.due": () => schedulesRepo.due(db, now),
  "schedules.lastRun": () => schedulesRepo.lastRun(db, 1),
  "schedules.recentRuns": () => schedulesRepo.recentRuns(db, limits.scheduleRunsShown),
  "schedules.unfinishedRuns": () => schedulesRepo.unfinishedRuns(db),
  "retention.sweep": () => retentionRepo.sweep(db, now),
};
for (const [name, call] of Object.entries(calls)) {
  label = name;
  call();
}
label = "";
const plans = [...seen].map(([sql, query]) => ({
  query,
  sql,
  plan: (
    prepare(`explain query plan ${sql}`).all(...Array(sql.split("?").length - 1).fill(null)) as {
      detail: string;
    }[]
  ).map((r) => r.detail),
}));

// A full retention window of minute samples: size on disk and read cost.
const pages = () => {
  sqlite.pragma("wal_checkpoint(TRUNCATE)");
  return statSync(join(dir, DB_FILE)).size;
};
const before = pages();
const rows = limits.diagHistoryRetentionMs / limits.diagHistoryIntervalMs;
sqlite.transaction(() => {
  for (let i = 0; i < rows; i++) {
    diagSamplesRepo.insert(db, {
      ts: now - i * limits.diagHistoryIntervalMs,
      inetStatus: "online",
      dialStatus: "connected",
      linkStatus: "plugged",
      decoMs: 3.2,
      decoLoss: 0,
      gatewayMs: 5.4,
      gatewayLoss: 0,
      dnsMs: 12.1,
      dnsLoss: 0,
      v4Ms: 21.7,
      v4Loss: 0,
      v6Ms: 24.3,
      v6Loss: 0,
    });
  }
})();
const bytesPerSample = (pages() - before) / rows;
const perDay = (24 * 60 * 60_000) / limits.diagHistoryIntervalMs;

const time = (fn: () => unknown, n = 20) => {
  const ms = Array.from({ length: n }, () => {
    const t = performance.now();
    fn();
    return performance.now() - t;
  });
  return { p50: round(percentile(ms, 50)), p95: round(percentile(ms, 95)) };
};
const history = Object.fromEntries(
  [1, 7, 30].map((days) => [
    `${days}d`,
    {
      ...time(() => readHistory(db, now - days * 86_400_000, now, now)),
      bytes: JSON.stringify(readHistory(db, now - days * 86_400_000, now, now)).length,
    },
  ]),
);
const sweepMs = time(() => retentionRepo.sweep(db, now), 5);

// What one write stores as snapshots, from the fixtures (the fake's redacted M4 replies).
const fixtures = loadFixtures().reads;
const perWrite = Object.values(REGISTRY)
  .filter((e) => e.snapshotReads?.length)
  .map((e) =>
    e.snapshotReads!.reduce((n, read) => {
      const value = fixtures.get(getEntry(read)!.opcode);
      return n + (value === undefined ? 0 : JSON.stringify(value).length);
    }, 0),
  );

const result = {
  date: new Date().toISOString(),
  journalMode,
  synchronous,
  indexes,
  plans,
  diagSamples: {
    rowsPerDay: perDay,
    bytesPerSample: round(bytesPerSample),
    kbPerDay: round((perDay * bytesPerSample) / 1024),
    mbAtRetention: round((rows * bytesPerSample) / 1024 / 1024),
  },
  history,
  sweepMs,
  snapshotBytesPerWrite: {
    writes: perWrite.length,
    median: percentile(perWrite, 50),
    max: Math.max(...perWrite),
  },
};
closeDb(db);
rmSync(dir, { recursive: true, force: true });
save("db.json", result);
for (const p of plans) console.log(p.query.padEnd(28), p.plan.join(" | "));
console.log({ ...result, plans: undefined, indexes: undefined });
console.log(indexes.map((i) => (i as { name: string }).name).join(", "));
