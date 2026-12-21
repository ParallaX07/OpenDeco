// A LAN IP change against the fake Deco (a real ssh2 server) that answers only at the address its
// own LAN_IP_GET reports: the gate retargets the session, the read-back is made at the new address
// (TDP finds the Deco there), and the automatic revert runs against the new address and moves the
// session back. Through the same service and gate the panel uses.

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../../db/testDb.ts";
import { addressAware, fakeLanIp } from "../../deco/fake/address.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "../../deco/fake/index.ts";
import { createLivePort } from "../../deco/port.ts";
import { DecoSession } from "../../deco/session.ts";
import { Transport } from "../../deco/transport.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { settingsRepo } from "../../repos/settingsRepo.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { createReads } from "../reads.ts";
import type { HostNet } from "../../gate/lanBody.ts";
import { loadLanIp, saveLanIp } from "./lanIp.ts";

const OLD = "192.168.68.1";
const NEW = "192.168.70.1";
const OVERRIDE_KEY = "deco.hostKey.hostOverride";

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
const sessions: DecoSession[] = [];

beforeEach(() => {
  t = makeTempDb();
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 300,
    lockNeverClosedCutoffMs: 50,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    rollbackConfirmMs: 500,
    lanRollbackConfirmMs: 500,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    rollbackBootGraceMs: 60_000,
  });
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  await fake?.stop();
  fake = undefined;
  restoreLimits();
  t.cleanup();
});

// This computer: wired on the old network, and (when the test says so) also in the new one.
const nets: HostNet[] = [];
const OLD_NET = { name: "eth0", ip: "192.168.68.50", mask: "255.255.255.0" };
const NEW_NET = { name: "eth0", ip: "192.168.70.50", mask: "255.255.255.0" };

async function setup() {
  nets.splice(0, nets.length, OLD_NET, NEW_NET);
  const base = loadFixtures();
  const reads = new Map(base.reads);
  reads.set(0x40c0, { reservation_list: [] });
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp } });
  const f = fake;
  const at = addressAware(f);
  const session = new DecoSession({
    db: t.db,
    config: { host: OLD, email: f.email, password: f.password },
    discover: at.discover,
    connect: (o) => Transport.connect(at.mapHost(o)),
    probe: at.probe,
    enabledGuarded: new Set([0x4212]),
  });
  sessions.push(session);
  const port = createLivePort(session, new Set([0x4212]));
  const lockout = createLockout();
  const gate = createGate({
    db: t.db,
    mode: "live",
    port,
    session,
    lockout,
    enabledAreas: ["lan"],
    allowUnverified: true,
    enabledGuarded: new Set([0x4212]),
    hostNets: () => nets,
    holdFullWhenNeverClosed: true,
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
  });
  const cached = createReads({ port, session: { status: () => session.status() } });
  return { session, gate, deps: { reads: cached, gate, hostNets: () => nets } };
}
const until = async (fn: () => boolean, ms = 8_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("LAN IP re-addressing", () => {
  it("finds the Deco at the new address, and the revert goes to the new address and back", async () => {
    const { session, gate, deps } = await setup();
    const view = await loadLanIp(deps.reads, () => nets);
    expect(view.ip).toBe(OLD);
    const started = await saveLanIp(deps, {
      settings: { ip: NEW, mask: "255.255.255.0" },
      version: view.version,
      confirm: "lan-ip",
    });
    if (!started.ok) throw new Error(started.error);
    const jobId = started.jobId;
    // sent, retargeted, read back at the new address
    await until(() => ["done", "failed"].includes(writeJobsRepo.get(t.db, jobId)?.state ?? ""));
    expect(writeJobsRepo.get(t.db, jobId)).toMatchObject({ state: "done", error: null });
    expect(fakeLanIp(fake!)).toBe(NEW);
    expect(settingsRepo.get(t.db, OVERRIDE_KEY)).toEqual({ from: OLD, to: NEW });
    // nobody answers: the revert is sent through the new address and the session moves back
    await until(() => writeJobsRepo.get(t.db, jobId)?.rollbackState === "reverted");
    await until(() => {
      const undo = writeJobsRepo.get(t.db, jobId)?.rollbackJobId;
      return undo !== null && undo !== undefined && writeJobsRepo.get(t.db, undo)?.state === "done";
    });
    expect(fakeLanIp(fake!)).toBe(OLD);
    expect(settingsRepo.get(t.db, OVERRIDE_KEY)).toBeUndefined();
    await gate.settled();
    expect(gate.writesStopped()).toBeUndefined();
    expect(session.status().readOnly).toBe(false);
  }, 30_000);

  it("refuses a change this computer could not follow, before anything is sent", async () => {
    const { deps, gate } = await setup();
    nets.splice(0, nets.length, OLD_NET); // still only on the old network
    const view = await loadLanIp(deps.reads, () => nets);
    const started = await saveLanIp(deps, {
      settings: { ip: NEW, mask: "255.255.255.0" },
      version: view.version,
      confirm: "lan-ip",
    });
    expect(started).toMatchObject({ ok: false });
    expect((started as { error: string }).error).toMatch(/no address in the new network/);
    expect(fake!.stats.writes).toBe(0);
    expect(gate.writesStopped()).toBeUndefined();
    // the gate enforces it too: a service that was told otherwise still sends nothing
    const viaGate = await saveLanIp(
      { ...deps, hostNets: () => [OLD_NET, NEW_NET] },
      { settings: { ip: NEW, mask: "255.255.255.0" }, version: view.version, confirm: "lan-ip" },
    );
    if (!viaGate.ok) throw new Error(viaGate.error);
    await gate.settled();
    expect(writeJobsRepo.get(t.db, viaGate.jobId)).toMatchObject({ state: "failed" });
    expect(writeJobsRepo.get(t.db, viaGate.jobId)?.error).toMatch(/no address in the new network/);
    expect(fake!.stats.writes).toBe(0);
    gate.clearWritesStopped();
    // another network of the host that overlaps the new one (docker0) is refused too
    nets.splice(0, nets.length, OLD_NET, NEW_NET, {
      name: "docker0",
      ip: "192.168.70.9",
      mask: "255.255.0.0",
    });
    const again = await saveLanIp(deps, {
      settings: { ip: NEW, mask: "255.255.255.0" },
      version: view.version,
      confirm: "lan-ip",
    });
    expect((again as { error: string }).error).toMatch(/overlaps docker0/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a session built after a move starts at the moved address", async () => {
    settingsRepo.set(t.db, OVERRIDE_KEY, { from: OLD, to: NEW }, 1);
    const base = loadFixtures();
    const reads = new Map(base.reads);
    reads.set(0x4211, {
      ...(reads.get(0x4211) as object),
      lan_ip: { ip: NEW, mask: "255.255.255.0" },
    });
    fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp } });
    const at = addressAware(fake);
    const asked: string[] = [];
    const session = new DecoSession({
      db: t.db,
      config: { host: OLD, email: fake.email, password: fake.password },
      discover: (h) => (asked.push(h), at.discover(h)),
      connect: (o) => Transport.connect(at.mapHost(o)),
      probe: at.probe,
    });
    sessions.push(session);
    await createLivePort(session).read("LAN_IP_GET");
    expect(asked[0]).toBe(NEW);
  });

  it("looks at the old address when the new one answers nothing (the write never applied)", async () => {
    const { session, deps } = await setup();
    await session.retarget(OLD, NEW); // the gate sent a write the Deco did not apply
    expect(fakeLanIp(fake!)).toBe(OLD);
    await expect(deps.reads.get("LAN_IP_GET")).resolves.toBeDefined();
    expect(settingsRepo.get(t.db, OVERRIDE_KEY)).toBeUndefined();
  });
});
