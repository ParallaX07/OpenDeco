// Builds the router port, the write gate and the cached read port the app
// serves, the same way for index.ts and the dev server plugin.

import { localHostNets } from "./hostNets.ts";
import { localHostIdentity } from "./features/clients/guard.ts";
import type { Db } from "./db/client.ts";
import { withReadCache } from "./deco/cachedPort.ts";
import type { RouterPort } from "./deco/port.ts";
import { createRouter, type Router } from "./deco/router.ts";
import type { Env } from "./env.ts";
import { createReads, type Reads } from "./features/reads.ts";
import {
  runConnectivityCheck,
  type DiagnosticsProbe,
} from "./features/connectivity/connectivity.ts";
import { createDiagnostics, type Diagnostics } from "./features/diagnostics/diagnostics.ts";
import { createOnu, type Onu } from "./features/diagnostics/onu/service.ts";
import { cachedDecoIp } from "./features/diagnostics/onu/decoIp.ts";
import { localGuardNets, systemRouteLookup } from "./features/diagnostics/onu/guard.ts";
import { createSpeedTest, type SpeedTest } from "./features/diagnostics/speedtest.ts";
import { createLineLoad } from "./gate/lineLoad.ts";
import { createHistoryLoop } from "./features/diagnostics/historyLoop.ts";
import { createScheduler } from "./features/schedules/scheduler.ts";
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
  diagnostics: Diagnostics;
  // Off (undefined) unless enabled by the environment.
  speedtest?: SpeedTest;
  onu?: Onu;
  close(): Promise<void>;
};

// The gate's port: the raw router port, never the cached one (a cached read
// could satisfy a verify). It forwards reads and writes unchanged. Reads taken
// while the post-write lockout or a reboot / Optimize watch runs, after the gate has sent a
// write (the verify and watch reads), are also copied into the cached port, which only feeds the
// app's own reads. Pre-write snapshot reads are never copied.
export function createGatePort(
  raw: RouterPort,
  cached: { remember(name: string, value: unknown): void },
  lockout: { locked(): boolean },
  gate: () => { holdsReads(): boolean },
): RouterPort {
  let written = false;
  return {
    async read(name, opts) {
      const value = await raw.read(name, opts);
      if (!lockout.locked() && !gate().holdsReads()) written = false;
      else if (written) cached.remember(name, value);
      return value;
    },
    write(name, body, opts) {
      written = true;
      return raw.write(name, body, opts);
    },
  };
}

// No panel-host probe says anything about the fake line: every tool is "unavailable".
const fakeModeProbe: DiagnosticsProbe = {
  ping: async () => "unavailable",
  resolve: async () => true,
  pingStats: async () => ({ status: "unavailable" }),
  tracepath: async () => ({ status: "unavailable" }),
  lookup: async () => ({ status: "unavailable" }),
  icmpMode: async () => "unavailable",
};

// The app's read port: cache only while the post-write lockout runs, and while a reboot or
// Optimize is watched (the watch outlasts the lockout, and a read then could log in unprobed).
export function createAppPort(
  raw: RouterPort,
  lockout: { locked(): boolean },
  gate: () => { holdsReads(): boolean },
) {
  return withReadCache(raw, { locked: () => lockout.locked() || gate().holdsReads() });
}

export async function createWiring(env: Env, db: Db): Promise<Wiring> {
  const router = await createRouter(env, db);
  const lockout = createLockout();
  // `gate` is made below; nothing reads this port before it exists.
  const port = createAppPort(router.port, lockout, () => gate);
  const gatePort = createGatePort(router.port, port, lockout, () => gate);
  // Fake mode: the check reads only the fake's INTERNET_GET (status, WAN address); no
  // ping or DNS from this host, which says nothing about the fake line.
  const probe: DiagnosticsProbe = env.DECO_MODE === "fake" ? fakeModeProbe : createSystemProbe();
  const lineLoad = createLineLoad();
  const gate = createGate({
    db,
    lineLoad,
    // `reads` is made below; no job ends before it exists.
    onJobEnd: (names) => reads.invalidate(...names),
    mode: env.DECO_MODE,
    port: gatePort,
    session: router.session,
    lockout,
    ping: (host) => probe.ping(host),
    enabledAreas: env.DECO_WRITES,
    hostNets: localHostNets,
    hostMacs: () => [...localHostIdentity().macs],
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
  const reads = createReads({ port, session: router.session, now: Date.now });
  // Start the ICMP self-test now so the first run does not wait for it.
  void probe.icmpMode();
  const targets = {
    publicV4: env.DIAG_PUBLIC_V4,
    publicV6: env.DIAG_PUBLIC_V6,
    dnsName: env.DIAG_DNS_NAME,
  };
  // Connection History: reads only the cache, so it adds no router traffic.
  const history = createHistoryLoop({ db, probe, reads, targets, decoHost: env.DECO_HOST });
  history.start();
  // Panel-side schedules: sends only the named, verified actions, through the gate.
  const schedules = createScheduler({
    db,
    reads,
    gate,
    session: router.session,
    lockout,
    enabledAreas: env.DECO_WRITES,
    mode: env.DECO_MODE,
    wake: () => port.read("INTERNET_GET"),
  });
  schedules.start();
  const speedtest =
    env.SPEEDTEST_PROVIDER === "cloudflare"
      ? createSpeedTest({ db, lineLoad, gateBusy: () => gate.busy() })
      : undefined;
  // Opt-in: only with ONU_HOST and its login. The Deco's LAN address (for the guard) comes from
  // the read layer, else DECO_HOST.
  const onuConfig =
    env.ONU_HOST && env.ONU_USERNAME && env.ONU_PASSWORD
      ? { host: env.ONU_HOST, username: env.ONU_USERNAME, password: env.ONU_PASSWORD }
      : undefined;
  // The lock keeps a keyed hash of the failed password, so SESSION_SECRET is required: without
  // one the feature stays off (never a fixed key).
  if (onuConfig && !env.SESSION_SECRET) {
    log.warn("ONU status read is off: ONU_HOST is set but SESSION_SECRET is not");
  }
  const onu =
    onuConfig && env.SESSION_SECRET
      ? createOnu({
          db,
          config: onuConfig,
          nets: localGuardNets,
          decoIp: cachedDecoIp(reads, env.DECO_HOST),
          hashSalt: env.SESSION_SECRET,
          route: systemRouteLookup,
        })
      : undefined;
  return {
    port,
    session: router.session,
    gate,
    reads,
    diagnostics: createDiagnostics({
      reads,
      probe,
      hostNets: localHostNets,
      targets,
      decoHost: env.DECO_HOST,
      onu,
    }),
    speedtest,
    onu,
    close() {
      history.stop();
      schedules.stop();
      return router.close();
    },
  };
}
