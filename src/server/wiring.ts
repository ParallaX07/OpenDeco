// Builds the router port, the write gate and the cached read port the app
// serves, the same way for index.ts and the dev server plugin.

import type { Db } from "./db/client.ts";
import { withReadCache } from "./deco/cachedPort.ts";
import type { RouterPort } from "./deco/port.ts";
import { createRouter, type Router } from "./deco/router.ts";
import type { Env } from "./env.ts";
import { createReads, type Reads } from "./features/reads.ts";
import { createGate } from "./gate/jobs.ts";
import { createLockout } from "./gate/lockout.ts";
import { log } from "./log.ts";

export type Wiring = {
  // Reads go through the cache, which answers while the control port is locked.
  port: RouterPort;
  session: Router["session"];
  gate: ReturnType<typeof createGate>;
  // The one shared read cache: every app instance (the dev server builds one
  // per request) must use it, or reads stop coalescing and pile up on the Deco.
  reads: Reads;
  close(): Promise<void>;
};

export async function createWiring(env: Env, db: Db): Promise<Wiring> {
  const router = await createRouter(env, db);
  const lockout = createLockout();
  // The gate reads and writes through the raw port.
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
  const port = withReadCache(router.port, lockout);
  return {
    port,
    session: router.session,
    gate,
    reads: createReads({ port, session: router.session, now: Date.now }),
    close: () => router.close(),
  };
}
