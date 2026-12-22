// Test-only: an in-memory Deco (fixture reads, writes applied by the fake Deco's
// own appliers) behind the real gate and read layer, with a clock the test moves.

import type { SessionStatus } from "../deco/session.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import type { Db } from "../db/client.ts";
import { createGate } from "../gate/jobs.ts";
import { createLockout } from "../gate/lockout.ts";
import { stubSession } from "./panel.ts";

const READ_OF: Record<string, string> = {
  WIRELESS_SET: "WIRELESS_GET",
  CLIENT_LIST_BLOCK: "BLOCKED_LIST_GET",
  BLOCKED_LIST_UNBLOCK: "BLOCKED_LIST_GET",
};

// `appliers`: the fake Deco's WRITE_APPLIERS, handed in because only test files may import it.
type Appliers = Readonly<Record<number, { apply: (cur: any, params: any) => unknown }>>;

export function testDeco(db: Db, areas: string[], appliers: Appliers) {
  const fixtures = loadFixtures();
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const reads: string[] = [];
  const get = (name: string) => {
    if (!state.has(name)) {
      state.set(name, structuredClone(fixtures.reads.get(getEntry(name)!.opcode)));
    }
    return state.get(name);
  };
  // The fixture's Guest Network is open, which a scheduled "on" refuses: secure it.
  for (const band of ["band2_4", "band5_1"]) {
    get("WIRELESS_GET")[band].guest.encryption_mode = "wpa2";
    get("WIRELESS_GET")[band].guest.password = Buffer.from("guest-pass-1").toString("base64");
  }
  const port: RouterPort = {
    async read(name) {
      await Promise.resolve();
      reads.push(name);
      return structuredClone(get(name));
    },
    async write(name, body) {
      sent.push({ name, body: structuredClone(body) });
      const applier = appliers[getEntry(name)!.opcode]!;
      const read = READ_OF[name]!;
      state.set(read, applier.apply(structuredClone(get(read)), structuredClone(body.params)));
    },
  };
  const session: { over: Partial<SessionStatus> } = { over: {} };
  const status = (): SessionStatus => ({
    ...(stubSession().status() as SessionStatus),
    ...session.over,
  });
  const lockout = createLockout();
  const gate = createGate({
    db,
    mode: "fake",
    port,
    session: { status, probeReachable: async () => true },
    lockout,
    enabledAreas: areas,
  });
  return { port, gate, lockout, session, status, sent, reads, get };
}
