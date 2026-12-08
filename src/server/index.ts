import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { dbFileFor, openDb } from "./db/client.ts";
import { createRouter } from "./deco/router.ts";
import { withReadCache } from "./deco/cachedPort.ts";
import { createGate } from "./gate/jobs.ts";
import { createLockout } from "./gate/lockout.ts";
import { loadDotEnv, parseEnv } from "./env.ts";
import { limits } from "./limits.ts";
import { log, registerSecrets } from "./log.ts";
import { retentionRepo } from "./repos/retentionRepo.ts";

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
    log.info("retention sweep", `snapshots=${removed.snapshots}`, `events=${removed.events}`);
  } catch (err) {
    log.error("retention sweep failed", err);
  }
}
sweep();
setInterval(sweep, limits.retentionSweepMs).unref();

const router = await createRouter(env, db);
// Let go of the Deco's one admin session on the way out.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void router.close().finally(() => process.exit(0));
  });
}

// The gate reads and writes through the raw port; everything else reads through
// the cached one, which answers from cache while the control port is locked.
const lockout = createLockout();
const gate = createGate({
  db,
  mode: env.DECO_MODE,
  port: router.port,
  session: router.session,
  lockout,
  enabledAreas: env.DECO_WRITES,
});
// A restart mid-job finishes at the verify step before anything new is written.
void gate.resume().catch((err) => log.error("resuming write jobs failed", err));

const app = createApp(env, {
  clientDir: env.CLIENT_DIR,
  db,
  port: withReadCache(router.port, lockout),
});

serve({ fetch: app.fetch, hostname: env.HOST, port: env.PORT }, (info) => {
  log.info(
    `deco-panel listening on http://${info.address}:${info.port}`,
    `mode=${env.DECO_MODE}`,
    `writes=${env.DECO_WRITES.join(",") || "off"}`,
  );
});
