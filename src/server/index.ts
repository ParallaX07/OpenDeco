import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { dbFileFor, openDb } from "./db/client.ts";
import { loadDotEnv, parseEnv } from "./env.ts";
import { limits } from "./limits.ts";
import { log, registerSecrets } from "./log.ts";
import { retentionRepo } from "./repos/retentionRepo.ts";
import { createWiring } from "./wiring.ts";

loadDotEnv();
const env = parseEnv();
registerSecrets(env);

process.on("uncaughtException", (err) => {
  log.error("uncaught exception", err);
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  log.error("unhandled rejection", reason);
});

if (env.HOST === "0.0.0.0" && process.env.NODE_ENV === "production") {
  log.warn("HOST is 0.0.0.0, so the panel listens on every interface; set HOST to the LAN IP");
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

const wiring = await createWiring(env, db);
// Let go of the Deco's one admin session on the way out.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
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

serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT }, (info) => {
  log.info(
    `deco-panel listening on http://${info.address}:${info.port}`,
    `mode=${env.DECO_MODE}`,
    `writes=${env.DECO_WRITES.join(",") || "off"}`,
  );
});
