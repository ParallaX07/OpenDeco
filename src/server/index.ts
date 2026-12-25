import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { startBackups } from "./backup.ts";
import { claimDb, dbFileFor, openDb } from "./db/client.ts";
import { demoWritesOnLive, loadDotEnv, parseEnv } from "./env.ts";
import { limits } from "./limits.ts";
import { log, registerSecrets } from "./log.ts";
import { retentionRepo } from "./repos/retentionRepo.ts";
import { createWiring } from "./wiring.ts";

loadDotEnv();
const env = parseEnv();
registerSecrets(env);
if (demoWritesOnLive(env)) {
  log.info(
    "new changes are off: DECO_WRITES was chosen for the demo. Run the setup again and choose your real Deco to allow them",
  );
}

process.on("uncaughtException", (err) => {
  log.error("uncaught exception", err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  log.error("unhandled rejection", reason);
});

// Before anything that writes to the database or reaches the Deco.
if (!claimDb(env.DATA_DIR, dbFileFor(env.DECO_MODE))) {
  log.error(
    "Deco Panel is already running with this data folder. Stop it first, then start again.",
  );
  process.exit(1);
}
const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor(env.DECO_MODE));

function sweep(): void {
  try {
    const removed = retentionRepo.sweep(db, Date.now());
    log.info(
      "retention sweep",
      `snapshots=${removed.snapshots}`,
      `events=${removed.events}`,
      `diagSamples=${removed.diagSamples}`,
      `sessions=${removed.sessions}`,
    );
    // A backlog is cleared a batch at a time, with requests served in between.
    if (removed.more) setTimeout(sweep, limits.retentionBatchGapMs).unref();
  } catch (err) {
    log.error("retention sweep failed", err);
  }
}
sweep();
setInterval(sweep, limits.retentionSweepMs).unref();

// Fake-mode backups go in their own folder so they never push out live copies.
const backupDir = join(env.DATA_DIR, "backups", ...(env.DECO_MODE === "fake" ? ["fake"] : []));
const wiring = await createWiring(env, db);
const stopBackups = startBackups(db, backupDir, () => wiring.reads.cached());
// Let go of the Deco's one admin session on the way out. Windows has no SIGTERM: closing the
// console window arrives as SIGHUP and Ctrl+Break as SIGBREAK. Not on Linux, where handling
// SIGHUP would undo `nohup`.
const stopSignals: NodeJS.Signals[] =
  process.platform === "win32" ? ["SIGINT", "SIGHUP", "SIGBREAK"] : ["SIGINT", "SIGTERM"];
for (const signal of stopSignals) {
  process.once(signal, () => {
    stopBackups();
    void wiring.close().finally(() => process.exit(0));
  });
}

const app = createApp(env, {
  clientDir: env.CLIENT_DIR,
  db,
  port: wiring.port,
  session: wiring.session,
  gate: wiring.gate,
  reads: wiring.reads,
  diagnostics: wiring.diagnostics,
  speedtest: wiring.speedtest,
});

const server = serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT }, (info) => {
  log.info(
    `deco-panel listening on http://${info.address}:${info.port}`,
    `mode=${env.DECO_MODE}`,
    `writes=${env.DECO_WRITES.join(",") || "off"}`,
  );
});
server.on("error", (err: NodeJS.ErrnoException) => {
  // Wi-Fi not connected yet, or the router gave this computer another address.
  if (err.code !== "EADDRNOTAVAIL") throw err;
  log.error(
    `HOST=${env.HOST} is not an address of this computer now: check that it is connected, or set HOST to its current LAN IP`,
  );
  process.exit(1);
});
