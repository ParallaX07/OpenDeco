// Test-only: the server stack as wiring.ts builds it (session, lockout, cached port, gate, reads,
// Hono app) against a fake Deco the test keeps hold of, and a seeded random source. createWiring
// itself starts its own fake, which a fault-injection test cannot reach.

import { createApp } from "../app.ts";
import type { Db } from "../db/client.ts";
import { createLivePort } from "../deco/port.ts";
import { DecoSession } from "../deco/session.ts";
import { discover } from "../deco/tdp.ts";
import { createReads, unsettledWrites, type Reads } from "../features/reads.ts";
import { createGate } from "../gate/jobs.ts";
import { createLockout } from "../gate/lockout.ts";
import { createAppPort, createGatePort } from "../wiring.ts";
import { authed, login, panelEnv } from "./panel.ts";

// mulberry32: the same seed gives the same sequence on every run.
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// Where the test's fake Deco listens and what it accepts.
type Target = { host: string; email: string; password: string; tdpPort: number };

export async function panelStack(db: Db, fake: Target) {
  const session = new DecoSession({
    db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort }),
  });
  const live = createLivePort(session);
  const lockout = createLockout();
  const port = createAppPort(live, lockout, () => gate);
  const gate = createGate({
    db,
    mode: "fake",
    port: createGatePort(live, port, lockout, () => gate),
    session,
    lockout,
    enabledAreas: ["led"],
    onJobEnd: (names) => reads.invalidate(...names),
  });
  const reads: Reads = createReads({
    port,
    session,
    unsettled: unsettledWrites(db, () => lockout.locked() || gate.holdsReads() || gate.undoing()),
  });
  const env = await panelEnv({ DECO_PASSWORD: fake.password });
  const app = createApp(env, { db, port, session, gate, reads });
  return {
    api: authed(app, await login(app)),
    gate,
    session,
    async close() {
      gate.dispose();
      await session.close();
    },
  };
}
