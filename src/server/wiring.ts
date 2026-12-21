// Builds the router port, the write gate and the cached read port the app
// serves, the same way for index.ts and the dev server plugin.

import { localHostNets } from "./hostNets.ts";
import type { Db } from "./db/client.ts";
import { withReadCache } from "./deco/cachedPort.ts";
import type { RouterPort } from "./deco/port.ts";
import { createRouter, type Router } from "./deco/router.ts";
import type { Env } from "./env.ts";
import { createReads, type Reads } from "./features/reads.ts";
import { runConnectivityCheck, type Probe } from "./features/connectivity/connectivity.ts";
import { createSystemProbe } from "./features/connectivity/probe.ts";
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

// The gate's port: the raw router port, never the cached one (a cached read
// could satisfy a verify). It forwards reads and writes unchanged. Reads taken
// while the post-write lockout runs, after the gate has sent a write (the
// verify read-back), are also copied into the cached port, which only feeds the
// app's own reads. Pre-write snapshot reads are never copied.
export function createGatePort(
  raw: RouterPort,
  cached: { remember(name: string, value: unknown): void },
  lockout: { locked(): boolean },
): RouterPort {
  let written = false;
  return {
    async read(name, opts) {
      const value = await raw.read(name, opts);
      if (!lockout.locked()) written = false;
      else if (written) cached.remember(name, value);
      return value;
    },
    write(name, body, opts) {
      written = true;
      return raw.write(name, body, opts);
    },
  };
}

export async function createWiring(env: Env, db: Db): Promise<Wiring> {
  const router = await createRouter(env, db);
  const lockout = createLockout();
  const port = withReadCache(router.port, lockout);
  const gatePort = createGatePort(router.port, port, lockout);
  // Fake mode: the check reads only the fake's INTERNET_GET (status, WAN address); no
  // ping or DNS from this host, which says nothing about the fake line.
  const probe: Probe =
    env.DECO_MODE === "fake"
      ? { ping: async () => "unavailable", resolve: async () => true }
      : createSystemProbe();
  const gate = createGate({
    db,
    mode: env.DECO_MODE,
    port: gatePort,
    session: router.session,
    lockout,
    enabledAreas: env.DECO_WRITES,
    hostNets: localHostNets,
    connectivityCheck: (opts) =>
      runConnectivityCheck({
        // The check never knocks on the Deco's door while the post-write lockout
        // runs, and logs in again only when the gate asks for it (once, after a
        // revert; the session never retries a failed login). No answer is
        // "unknown", not a failed link.
        readInternet: async () => {
          if (lockout.locked()) throw new Error("the Deco is locked after the write");
          return gatePort.read("INTERNET_GET", { existingLinkOnly: !opts?.freshLogin });
        },
        probe,
      }),
  });
  // A restart mid-job finishes at the verify step before anything new is written.
  void gate.resume().catch((err) => log.error("resuming write jobs failed", err));
  return {
    port,
    session: router.session,
    gate,
    reads: createReads({ port, session: router.session, now: Date.now }),
    close: () => router.close(),
  };
}
