// IPv6 changes against the fake Deco (a real ssh2 server), through the same gate and
// saveSettings the panel uses: one job per change however many requests it sends, the
// rollback watch, the direction rule (an automatic revert never turns IPv6 on), the
// immediate undo of a job left part-way, the check after every revert, and the live
// scripts' stop helper (interrupt and `finally`).

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { onInterrupt, stopAfterSend } from "../../../../scripts/live/lib/stop.ts";
import { IPV6_CONFIRM, ipv6ReadSchema, type Ipv6Settings } from "../../../shared/schemas/ipv6.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import { startFakeDeco, type FakeBehavior, type FakeDeco } from "../../deco/fake/index.ts";
import { createLivePort, type RouterPort } from "../../deco/port.ts";
import { DecoSession } from "../../deco/session.ts";
import { discover } from "../../deco/tdp.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { policyRepo } from "../../gate/policy.ts";
import { PPPOE_LOGIN_EXPIRED } from "../../gate/rollback.ts";
import { limits } from "../../limits.ts";
import { auditRepo } from "../../repos/auditRepo.ts";
import { writeJobsRepo, type WriteJobRow } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { runConnectivityCheck } from "../connectivity/connectivity.ts";
import { createReads } from "../reads.ts";
import { saveSettings, settingsFromRead, versionOf } from "./ipv6.ts";

const OP_IPV6_GET = 0x4006;
const OP_IPV6_SET = 0x4007;
const ON = loadFixtures().reads.get(OP_IPV6_GET) as Record<string, unknown>;
const OFF = { ...ON, enable_ipv6: false };

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
const sessions: DecoSession[] = [];

beforeEach(() => {
  panelGate = false;
  t = makeTempDb();
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 300,
    lockNeverClosedCutoffMs: 50,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    rollbackConfirmMs: 400,
    ipv6RollbackConfirmMs: 400,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    ipv6RollbackCheckSettleMs: 30,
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

// DNS from this host, per check: the test flips it to take the line down or bring it back.
const line = { dns: true };
// Set: the gate is the panel's own (no allowUnverified); only acceptUnverified lets an
// untested shape through.
let panelGate = false;

async function setup(
  ipv6: unknown,
  behavior: Partial<FakeBehavior> = {},
  wrap: (p: RouterPort) => RouterPort = (p) => p,
) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  reads.set(OP_IPV6_GET, ipv6);
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp }, behavior });
  line.dns = true;
  const f = fake;
  const session = new DecoSession({
    db: t.db,
    config: { host: f.host, email: f.email, password: f.password },
    discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
  });
  sessions.push(session);
  const port = wrap(createLivePort(session));
  const lockout = createLockout();
  const mkGate = (enabledAreas = ["ipv6"]) =>
    createGate({
      db: t.db,
      mode: "live",
      port,
      session,
      lockout,
      enabledAreas,
      allowUnverified: !panelGate, // the pd-off shape is below m4-verified; tests only
      holdFullWhenNeverClosed: true,
      connectivityCheck: () =>
        runConnectivityCheck({
          readInternet: async () => {
            if (lockout.locked()) throw new Error("locked after the write");
            return port.read("INTERNET_GET", { existingLinkOnly: true });
          },
          probe: { ping: async () => "reply", resolve: async () => line.dns },
        }),
    });
  const gate = mkGate();
  const reads2 = createReads({ port, session: { status: () => session.status() } });
  const change = async (to: (s: Ipv6Settings) => Ipv6Settings) => {
    const raw = await port.read("IPV6_GET");
    const here = settingsFromRead(ipv6ReadSchema.parse(raw));
    const from = here.settings!;
    const started = await saveSettings(
      { reads: reads2, gate },
      {
        settings: to(from),
        version: versionOf(raw),
        confirm: IPV6_CONFIRM,
        acceptUnverified: true,
      },
    );
    if (!started.ok) throw new Error(`refused: ${started.error}`);
    expect(started.jobIds).toHaveLength(1); // one job per change
    return started.jobIds[0]!;
  };
  return { gate, mkGate, port, change };
}

const job = (id: number) => writeJobsRepo.get(t.db, id)!;
const settle = async (gate: { settled(): Promise<void> }, until: () => boolean) => {
  await vi.waitFor(
    async () => {
      await gate.settled();
      expect(until()).toBe(true);
    },
    { timeout: 8_000, interval: 20 },
  );
  await gate.settled();
};
const rollbackOf = (j: WriteJobRow) =>
  j.rollbackJobId === null ? undefined : writeJobsRepo.get(t.db, j.rollbackJobId);

describe("IPv6 changes are watched and undone towards off", () => {
  it("(a) off -> on takes the line down: reverted to off on its own, the line is back, no stop", async () => {
    const { gate, port, change } = await setup(OFF, { ipv6OnDropsIpv4: true });
    const id = await change((s) => ({ ...s, enabled: true }));
    await settle(gate, () => job(id).rollbackState === "reverted" && !!rollbackOf(job(id)));
    await settle(gate, () => rollbackOf(job(id))!.state === "done");
    expect(job(id)).toMatchObject({
      state: "done",
      requestsSent: 2,
      rollbackReason: "check_failed",
    });
    // two requests on, then the one-request undo
    expect(fake!.stats.writes).toBe(3);
    expect(((await port.read("IPV6_GET")) as { enable_ipv6: boolean }).enable_ipv6).toBe(false);
    expect(((await port.read("INTERNET_GET")) as { ipv4: object }).ipv4).toMatchObject({
      dial_status: "connected",
      inet_status: "online",
    });
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("(b) on -> off whose check fails is not reverted (that would turn IPv6 on): writes stop", async () => {
    const { gate, change } = await setup(ON);
    const id = await change((s) => ({ ...s, enabled: false }));
    await settle(gate, () => job(id).state === "done");
    line.dns = false;
    await settle(gate, () => !!policyRepo.stopped(t.db));
    expect(fake!.stats.writes).toBe(1);
    expect(job(id).rollbackState).toBe("revert_failed");
    expect(job(id).rollbackJobId).toBeNull();
    expect(policyRepo.stopped(t.db)!.reason).toMatch(
      /an automatic revert never turns IPv6 back on .*can cut the internet.*Deco app/,
    );
  });

  it("panel gate: an accepted untested change that passes the check and is kept is recorded for promotion", async () => {
    panelGate = true;
    const { gate, change } = await setup(ON);
    const id = await change((s) => ({ ...s, prefixDelegation: false }));
    await settle(gate, () => job(id).state === "done");
    // Keep needs a fresh pass: retried until one lands between checks.
    await vi.waitFor(() => gate.keepChanges(id), { timeout: 8_000, interval: 5 });
    expect(job(id).rollbackState).toBe("kept");
    const rows = auditRepo.list(t.db, { limit: 20 }).filter((r) => r.jobId === id);
    expect(rows.map((r) => r.result)).toContainEqual(
      expect.stringMatching(
        /^rollback: kept; untested IPV6_SET shapes ran: .*pd-off.*read back equal, connectivity check passed/,
      ),
    );
    expect(fake!.stats.writes).toBe(2);
  });

  it("panel gate: an accepted untested change whose check fails is undone by its own job", async () => {
    panelGate = true;
    const { gate, port, change } = await setup(ON);
    const id = await change((s) => ({ ...s, assignedType: "rdnss" }));
    await settle(gate, () => job(id).state === "done");
    line.dns = false;
    await vi.waitFor(() => expect(job(id).rollbackJobId).not.toBeNull(), { timeout: 8_000 });
    line.dns = true;
    await settle(gate, () => rollbackOf(job(id))!.state === "done");
    expect(
      ((await port.read("IPV6_GET")) as { lan: { assigned_type: string } }).lan.assigned_type,
    ).toBe("slaac");
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("panel gate: a PPPoE password is held in memory only until its job ends, whatever the outcome", async () => {
    panelGate = true;
    const own = (s: Ipv6Settings): Ipv6Settings => ({
      ...s,
      enabled: true,
      connectionType: "pppoev6",
      syncIpv4Account: false,
      username: "isp-user",
      password: "pw-held-only-while-sent",
    });
    // Refused by the Deco on request 1: the job fails, the body is dropped.
    const { gate, change } = await setup(OFF, { rejectWriteNumber: { [OP_IPV6_SET]: 1 } });
    const id = await change(own);
    expect(gate.heldSecretBodies()).toBe(1);
    await settle(gate, () => job(id).state === "failed");
    expect(gate.heldSecretBodies()).toBe(0);
    // Refused by the gate before sending (writes stopped after it was queued): dropped too.
    policyRepo.clear(t.db);
    const id2 = await change(own);
    policyRepo.stop(t.db, { reason: "test", jobId: id2, at: Date.now() });
    await settle(gate, () => job(id2).state === "failed");
    expect(gate.heldSecretBodies()).toBe(0);
    expect(JSON.stringify(job(id2))).not.toContain(
      Buffer.from("pw-held-only-while-sent").toString("base64"),
    );
  });

  it("(c) on -> on (Prefix Delegation off) whose check fails: the two-request restore runs on its own", async () => {
    const { gate, port, change } = await setup(ON);
    const id = await change((s) => ({ ...s, prefixDelegation: false }));
    await settle(gate, () => job(id).state === "done");
    line.dns = false;
    // Not settle(): that would wait out the revert and its check with the line still down.
    await vi.waitFor(() => expect(job(id).rollbackJobId).not.toBeNull(), { timeout: 8_000 });
    line.dns = true; // the restore brings it back
    await settle(gate, () => rollbackOf(job(id))!.state === "done");
    const undo = rollbackOf(job(id))!;
    expect(undo.requestsSent).toBe(2);
    expect(JSON.parse(undo.leadJson!)).toHaveLength(1);
    expect(fake!.stats.writes).toBe(4);
    expect(
      ((await port.read("IPV6_GET")) as { wan: { enable_prefix_delegation: boolean } }).wan
        .enable_prefix_delegation,
    ).toBe(true);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("(c2) the two-request restore also runs when IPv6 changes were switched off before a restart", async () => {
    const { gate, mkGate, port, change } = await setup(ON);
    const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
    try {
      const id = await change((s) => ({ ...s, prefixDelegation: false }));
      await settle(gate, () => job(id).rollbackDeadline !== null);
      gate.dispose();
      writeJobsRepo.update(t.db, id, { rollbackDeadline: Date.now() - 1_000 }, Date.now());
      const restarted = mkGate([]);
      await restarted.resume();
      await settle(restarted, () => rollbackOf(job(id))?.state === "done");
      expect(rollbackOf(job(id))!.requestsSent).toBe(2);
      const now = (await port.read("IPV6_GET")) as { wan: { enable_prefix_delegation: boolean } };
      expect(now.wan.enable_prefix_delegation).toBe(true);
    } finally {
      restore();
    }
  });

  it("(d) request 2 refused after request 1: the snapshot goes back at once", async () => {
    const { gate, port, change } = await setup(OFF, { rejectWriteNumber: { [OP_IPV6_SET]: 2 } });
    const id = await change((s) => ({ ...s, enabled: true }));
    await settle(gate, () => !!rollbackOf(job(id)) && rollbackOf(job(id))!.state === "done");
    expect(job(id)).toMatchObject({
      state: "failed",
      requestsSent: 1,
      rollbackState: "reverted",
      rollbackReason: "partial",
    });
    expect(job(id).error).toMatch(/request 2 of 2 failed/);
    // request 1 stuck (the fake counts only accepted writes), then {enable_ipv6:false}
    expect(fake!.stats.writes).toBe(2);
    expect(((await port.read("IPV6_GET")) as { enable_ipv6: boolean }).enable_ipv6).toBe(false);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("turning IPv6 off with no read-back: the undo never turns it on by itself", async () => {
    let blind = false;
    const { gate, change } = await setup(ON, {}, (p) => ({
      ...p,
      read: async (name, o) => {
        if (blind) throw new Error("no answer");
        return p.read(name, o);
      },
      write: async (name, body, o) => {
        await p.write(name, body, o);
        blind = true;
      },
    }));
    const id = await change((s) => ({ ...s, enabled: false }));
    await settle(gate, () => !!policyRepo.stopped(t.db));
    expect(job(id).rollbackState).toBe("revert_failed");
    expect(job(id).error).toMatch(/turn IPv6 back on|IPv6 on/i);
    expect(fake!.stats.writes).toBeLessThanOrEqual(2); // only the change itself
    expect(job(id).rollbackJobId).toBeNull();
  });

  describe("(e) a restart between the two requests", () => {
    // Request 2 never answers, so the job stays "sending" with one request acknowledged;
    // a new gate on the same database is the restarted panel.
    const hangSecond = (p: RouterPort): RouterPort => {
      let n = 0;
      return {
        ...p,
        read: p.read.bind(p),
        write: (name, body, o) => {
          if (name === "IPV6_SET" && ++n === 2) return new Promise(() => {});
          return p.write(name, body, o);
        },
      };
    };

    it("sends the snapshot back on resume", async () => {
      const { mkGate, port, change } = await setup(OFF, {}, hangSecond);
      const id = await change((s) => ({ ...s, enabled: true }));
      await vi.waitFor(() => expect(job(id).requestsSent).toBe(1), { timeout: 5_000 });
      expect(job(id).state).toBe("sending");
      const restarted = mkGate();
      await restarted.resume();
      await settle(restarted, () => rollbackOf(job(id))?.state === "done");
      expect(job(id)).toMatchObject({ state: "failed", rollbackReason: "partial" });
      expect(job(id).error).toMatch(/a restart interrupted it between its requests/);
      expect(((await port.read("IPV6_GET")) as { enable_ipv6: boolean }).enable_ipv6).toBe(false);
    });

    it("panel gate: an accepted change whose undo is itself untested is still undone after a restart", async () => {
      panelGate = true;
      // The Deco runs an untested Assigned Type: the change to SLAAC is tested, its undo is not.
      const lan = (ON as { lan: Record<string, unknown> }).lan;
      const { mkGate, port, change } = await setup(
        { ...ON, lan: { ...lan, assigned_type: "rdnss" } },
        {},
        hangSecond,
      );
      const id = await change((s) => ({ ...s, assignedType: "slaac" }));
      await vi.waitFor(() => expect(job(id).requestsSent).toBe(1), { timeout: 5_000 });
      expect(job(id).acceptUnverified).toBe(true); // on the row, not only in memory
      const restarted = mkGate();
      await restarted.resume();
      await settle(restarted, () => rollbackOf(job(id))?.state === "done");
      expect(job(id)).toMatchObject({ state: "failed", rollbackReason: "partial" });
      expect(rollbackOf(job(id))).toMatchObject({ acceptUnverified: true, state: "done" });
      expect(
        ((await port.read("IPV6_GET")) as { lan: { assigned_type: string } }).lan.assigned_type,
      ).toBe("rdnss");
      expect(restarted.heldSecretBodies()).toBe(0);
    });

    it("panel gate: a restarted undo of an accepted change that fails still stops writes", async () => {
      panelGate = true;
      const lan = (ON as { lan: Record<string, unknown> }).lan;
      const { mkGate, change } = await setup(
        { ...ON, lan: { ...lan, assigned_type: "rdnss" } },
        { rejectWriteNumber: { [OP_IPV6_SET]: 2 } },
        hangSecond,
      );
      const id = await change((s) => ({ ...s, assignedType: "slaac" }));
      await vi.waitFor(() => expect(job(id).requestsSent).toBe(1), { timeout: 5_000 });
      const restarted = mkGate();
      await restarted.resume();
      await settle(restarted, () => !!policyRepo.stopped(t.db));
      expect(rollbackOf(job(id))?.state).toBe("failed");
      expect(policyRepo.stopped(t.db)).toBeDefined();
    });

    it("stops writes when the job has no restore", async () => {
      const { mkGate, change } = await setup(OFF, {}, hangSecond);
      const id = await change((s) => ({ ...s, enabled: true }));
      await vi.waitFor(() => expect(job(id).requestsSent).toBe(1), { timeout: 5_000 });
      t.db.$client.prepare("UPDATE write_jobs SET restore_json = NULL WHERE id = ?").run(id);
      const restarted = mkGate();
      await restarted.resume();
      await restarted.settled();
      expect(job(id).state).toBe("failed");
      expect(job(id).rollbackJobId).toBeNull();
      expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: id });
    });
  });

  it("(f) a revert that leaves the line down stops writes", async () => {
    const { gate, change } = await setup(ON);
    const id = await change((s) => ({ ...s, prefixDelegation: false }));
    await settle(gate, () => job(id).state === "done");
    line.dns = false; // and it stays down
    await settle(gate, () => !!policyRepo.stopped(t.db));
    expect(rollbackOf(job(id))!.state).toBe("done");
    expect(policyRepo.stopped(t.db)!.reason).toMatch(
      new RegExp(`the line is not back after the revert of job ${id}`),
    );
  });

  // Reports another Connection Type in IPV6_GET from `from` until the next IPv6 write.
  const mangleDialType =
    (from: "write2" | "check") =>
    (p: RouterPort): RouterPort => {
      let writes = 0;
      let on = false;
      return {
        ...p,
        write: async (name, body, o) => {
          if (name === "IPV6_SET") {
            writes++;
            on = from === "write2" && writes === 2;
          }
          return p.write(name, body, o);
        },
        read: async (name, o) => {
          if (name === "INTERNET_GET" && from === "check" && writes === 2) on = true;
          const r = (await p.read(name, o)) as Record<string, any>;
          return name === "IPV6_GET" && on ? { ...r, wan: { ...r.wan, dial_type: "dhcpv6" } } : r;
        },
      };
    };

  it("(i) both requests acknowledged, read-back mismatch, line down: IPv6 goes back off at once, then writes stop", async () => {
    const { gate, port, change } = await setup(
      OFF,
      { ipv6OnDropsIpv4: true },
      mangleDialType("write2"),
    );
    const id = await change((s) => ({ ...s, enabled: true }));
    await settle(gate, () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db));
    expect(job(id)).toMatchObject({
      state: "failed",
      requestsSent: 2,
      rollbackState: "reverted",
      rollbackReason: "verify_failed",
    });
    expect(fake!.stats.writes).toBe(3); // two on, one {enable_ipv6:false}
    expect(((await port.read("IPV6_GET")) as { enable_ipv6: boolean }).enable_ipv6).toBe(false);
    expect(policyRepo.stopped(t.db)!.reason).toMatch(new RegExp(`job ${id} did not verify`));
  });

  it("(j) an undo that only turns IPv6 off needs only IPv6 on: other fields that moved do not block it", async () => {
    const { gate, port, change } = await setup(
      OFF,
      { ipv6OnDropsIpv4: true },
      mangleDialType("check"),
    );
    const id = await change((s) => ({ ...s, enabled: true }));
    await settle(gate, () => rollbackOf(job(id))?.state === "done");
    expect(job(id)).toMatchObject({ state: "done", rollbackReason: "check_failed" });
    expect(((await port.read("IPV6_GET")) as { enable_ipv6: boolean }).enable_ipv6).toBe(false);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("(k) an on -> on change whose read-back reports IPv6 off sends nothing more and stops writes", async () => {
    let off = false;
    const { gate, change } = await setup(ON, {}, (p) => ({
      ...p,
      write: async (name, body, o) => {
        const r = await p.write(name, body, o);
        if (name === "IPV6_SET") off = true; // from now on the Deco reports IPv6 off
        return r;
      },
      read: async (name, o) => {
        const r = (await p.read(name, o)) as Record<string, unknown>;
        return name === "IPV6_GET" && off ? { ...r, enable_ipv6: false } : r;
      },
    }));
    const id = await change((s) => ({ ...s, prefixDelegation: false }));
    await settle(gate, () => !!policyRepo.stopped(t.db));
    expect(job(id).state).toBe("failed");
    expect(fake!.stats.writes).toBe(2); // the change only: no undo that would turn IPv6 on
    expect(job(id).rollbackJobId).toBeNull();
    expect(policyRepo.stopped(t.db)!.reason).toMatch(/never turns IPv6 back on/);
  });

  it("(l) an undo that carries enable_ipv6: true is refused by its own fresh read when IPv6 is off", async () => {
    // The read-back mismatches (another Connection Type) with IPv6 still on, so an undo is
    // owed; by the time it runs the Deco reports IPv6 off: it sends nothing, writes stop.
    let writes = 0;
    let readsAfter = 0;
    const { gate, change } = await setup(ON, {}, (p) => ({
      ...p,
      write: async (name, body, o) => {
        const r = await p.write(name, body, o);
        if (name === "IPV6_SET") writes++;
        return r;
      },
      read: async (name, o) => {
        const r = (await p.read(name, o)) as Record<string, any>;
        if (name !== "IPV6_GET" || writes < 2) return r;
        return ++readsAfter === 1
          ? { ...r, wan: { ...r.wan, dial_type: "dhcpv6" } }
          : { ...r, enable_ipv6: false };
      },
    }));
    const id = await change((s) => ({ ...s, prefixDelegation: false }));
    await settle(gate, () => !!policyRepo.stopped(t.db));
    expect(job(id)).toMatchObject({ state: "failed", rollbackReason: "verify_failed" });
    expect(rollbackOf(job(id))).toMatchObject({ state: "failed", requestsSent: 0 });
    expect(rollbackOf(job(id))!.error).toMatch(/no longer holds enable_ipv6/);
    expect(fake!.stats.writes).toBe(2);
  });

  it("(n) a Revert without the word is held to IPv6 on by the undo's own read, not by the snapshot", async () => {
    const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
    try {
      let off = false;
      const { gate, change } = await setup(ON, {}, (p) => ({
        ...p,
        read: async (name, o) => {
          const r = (await p.read(name, o)) as Record<string, unknown>;
          return name === "IPV6_GET" && off ? { ...r, enable_ipv6: false } : r;
        },
      }));
      const id = await change((s) => ({ ...s, prefixDelegation: false }));
      await settle(gate, () => job(id).state === "done" && job(id).rollbackState === "pending");
      // Neither the snapshot nor what the write set names enable_ipv6 any more: only the
      // rule itself can hold the undo (its restore body still sends enable_ipv6: true).
      const j = job(id);
      const snap = JSON.parse(
        (
          t.db.$client.prepare("SELECT json FROM snapshots WHERE id = ?").get(j.snapshotId) as {
            json: string;
          }
        ).json,
      );
      delete snap.enable_ipv6;
      t.db.$client
        .prepare("UPDATE snapshots SET json = ? WHERE id = ?")
        .run(JSON.stringify(snap), j.snapshotId);
      const expected = JSON.parse(j.expectedJson);
      delete expected.enable_ipv6;
      t.db.$client
        .prepare("UPDATE write_jobs SET expected_json = ? WHERE id = ?")
        .run(JSON.stringify(expected), id);
      expect(JSON.stringify(JSON.parse(j.restoreJson!))).toContain('"enable_ipv6":true');
      off = true;
      await gate.revertChanges(id); // a script's Revert: no word
      await settle(gate, () => !!rollbackOf(job(id)) && rollbackOf(job(id))!.state === "failed");
      expect(rollbackOf(job(id))).toMatchObject({ requestsSent: 0 });
      expect(rollbackOf(job(id))!.error).toMatch(/no longer holds enable_ipv6/);
      expect(fake!.stats.writes).toBe(2);
      expect(policyRepo.stopped(t.db)).toBeTruthy();
    } finally {
      restore();
    }
  });

  it("(m) a broken change is checked soon: the hold after an IPV6_SET ends at the cutoff", async () => {
    const restore = overrideLimits({ postWriteLockoutMs: 20_000, lockNeverClosedCutoffMs: 50 });
    try {
      const { gate, change } = await setup(OFF, { ipv6OnDropsIpv4: true });
      const t0 = Date.now();
      const id = await change((s) => ({ ...s, enabled: true }));
      await vi.waitFor(() => expect(job(id).rollbackJobId).not.toBeNull(), { timeout: 5_000 });
      expect(Date.now() - t0).toBeLessThan(5_000); // not the 20 s full hold
      await gate.settled();
    } finally {
      restore();
    }
  });

  it("an explicit Revert of a turn-off needs the word, then turns IPv6 back on in the M4 order", async () => {
    const { gate, port, change } = await setup(ON);
    const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
    try {
      const id = await change((s) => ({ ...s, enabled: false }));
      await settle(gate, () => job(id).state === "done" && job(id).rollbackState === "pending");
      expect(gate.revertTurnsIpv6On(job(id))).toBe(true);
      await expect(gate.revertChanges(id)).rejects.toMatchObject({ reason: "unconfirmed" });
      await gate.revertChanges(id, { confirm: IPV6_CONFIRM });
      await settle(gate, () => rollbackOf(job(id))?.state === "done");
      expect(rollbackOf(job(id))!.requestsSent).toBe(2);
      expect(((await port.read("IPV6_GET")) as { enable_ipv6: boolean }).enable_ipv6).toBe(true);
    } finally {
      restore();
    }
  });

  describe("an IPv6 PPPoE login of its own that is not kept stops writes, whatever the end", () => {
    const own = (s: Ipv6Settings): Ipv6Settings => ({
      ...s,
      enabled: true,
      connectionType: "pppoev6",
      syncIpv4Account: false,
      username: "isp-user",
      password: "isp-pass",
    });
    const stoppedForLogin = () =>
      expect(policyRepo.stopped(t.db)?.reason).toMatch(
        /^an IPv6 PPPoE login was sent and not kept; confirm the credentials with the ISP before trying again/,
      );

    it("check_failed", async () => {
      const { gate, change } = await setup(OFF);
      const id = await change(own);
      await settle(gate, () => job(id).state === "done");
      line.dns = false;
      await vi.waitFor(() => expect(job(id).rollbackJobId).not.toBeNull(), { timeout: 8_000 });
      line.dns = true;
      await settle(gate, () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db));
      expect(job(id).rollbackReason).toBe("check_failed");
      stoppedForLogin();
    });

    it("timeout", async () => {
      const { gate, change } = await setup(OFF);
      const id = await change(own);
      await settle(gate, () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db));
      expect(job(id).rollbackReason).toBe("timeout");
      stoppedForLogin();
    });

    it("user", async () => {
      const { gate, change } = await setup(OFF);
      const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
      try {
        const id = await change(own);
        await settle(gate, () => job(id).state === "done" && job(id).rollbackState === "pending");
        await gate.revertChanges(id);
        await settle(
          gate,
          () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db),
        );
        expect(job(id).rollbackReason).toBe("user");
        stoppedForLogin();
      } finally {
        restore();
      }
    });

    it("partial", async () => {
      const { gate, change } = await setup(OFF, { rejectWriteNumber: { [OP_IPV6_SET]: 2 } });
      const id = await change(own);
      await settle(gate, () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db));
      expect(job(id).rollbackReason).toBe("partial");
      stoppedForLogin();
    });

    it("verify_failed", async () => {
      const { gate, change } = await setup(OFF, {}, mangleDialType("write2"));
      const id = await change(own);
      await settle(gate, () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db));
      expect(job(id).rollbackReason).toBe("verify_failed");
      stoppedForLogin();
      expect(policyRepo.stopped(t.db)!.reason).toMatch(new RegExp(`job ${id} did not verify`));
    });

    // The watch was pending when the panel went down; the restarted panel finds it past
    // its deadline: within the boot grace it is reverted, past it dropped as expired.
    const restartPast = async (pastMs: number) => {
      const { gate, mkGate, change } = await setup(OFF);
      const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
      try {
        const id = await change(own);
        await settle(gate, () => job(id).rollbackDeadline !== null);
        t.db.$client
          .prepare("UPDATE write_jobs SET rollback_deadline = ? WHERE id = ?")
          .run(Date.now() - pastMs, id);
        const writes = fake!.stats.writes;
        const restarted = mkGate();
        await restarted.resume();
        return { id, restarted, writes };
      } finally {
        restore();
      }
    };
    it("boot: reverted on resume within the grace, then writes stop", async () => {
      const { id, restarted } = await restartPast(1_000);
      await settle(
        restarted,
        () => rollbackOf(job(id))?.state === "done" && !!policyRepo.stopped(t.db),
      );
      expect(job(id).rollbackReason).toBe("boot");
      stoppedForLogin();
    });

    it("expired at boot: nothing sent back, writes stop naming the login", async () => {
      const { id, restarted, writes } = await restartPast(limits.rollbackBootGraceMs + 1_000);
      await restarted.settled();
      expect(job(id)).toMatchObject({ rollbackState: "expired", rollbackJobId: null });
      expect(fake!.stats.writes).toBe(writes);
      expect(policyRepo.stopped(t.db)?.reason).toBe(PPPOE_LOGIN_EXPIRED);
      expect(policyRepo.stopped(t.db)?.jobId).toBe(id);
    });

    it("kept: no stop", async () => {
      const { gate, change } = await setup(OFF);
      const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
      try {
        const id = await change(own);
        await settle(gate, () => job(id).state === "done");
        // Keep needs a fresh pass: retried until one lands between checks.
        await vi.waitFor(() => gate.keepChanges(id), { timeout: 8_000, interval: 5 });
        expect(job(id).rollbackState).toBe("kept");
        expect(policyRepo.stopped(t.db)).toBeUndefined();
      } finally {
        restore();
      }
    });
  });
});

describe("the live scripts' stop helper with a real gate", () => {
  it("(g) an interrupt while a watched job is in flight reverts it, then stops writes", async () => {
    const restore = overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
    try {
      const { gate, port, change } = await setup(ON);
      const halt = stopAfterSend(t.db);
      const signals = new EventEmitter();
      let code: number | undefined;
      const order: string[] = [];
      const off = onInterrupt({
        db: t.db,
        gate,
        halt,
        close: async () => void order.push("close"),
        print: (l) => order.push(l),
        signals,
        exit: (c) => (code = c),
      });
      const id = await change((s) => ({ ...s, prefixDelegation: false }));
      // the change has reached the Deco and is still in flight
      await vi.waitFor(() => expect(job(id).requestsSent).toBeGreaterThan(0), { timeout: 5_000 });
      signals.emit("SIGINT");
      await vi.waitFor(() => expect(code).toBe(130), { timeout: 8_000 });
      off();
      expect(job(id).rollbackState).toBe("reverted");
      expect(rollbackOf(job(id))!.state).toBe("done");
      expect(
        ((await port.read("IPV6_GET")) as { wan: { enable_prefix_delegation: boolean } }).wan
          .enable_prefix_delegation,
      ).toBe(true);
      expect(policyRepo.stopped(t.db)).toBeTruthy();
      expect(order.at(-1)).toBe("close");
    } finally {
      restore();
    }
  });

  it("(h) a stop asked for while the undo is queued waits for it: settle, then flush applies it", async () => {
    // The undo's first request (the third IPV6_SET) waits until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let n = 0;
    const { gate, change } = await setup(ON, {}, (p) => ({
      ...p,
      read: p.read.bind(p),
      write: async (name, body, o) => {
        if (name === "IPV6_SET" && ++n === 3) await held;
        return p.write(name, body, o);
      },
    }));
    const halt = stopAfterSend(t.db);
    const id = await change((s) => ({ ...s, prefixDelegation: false }));
    await settle(gate, () => job(id).state === "done");
    line.dns = false;
    await vi.waitFor(() => expect(n).toBe(3), { timeout: 8_000 });
    line.dns = true;
    // The script stops while the undo is sending: held, not applied.
    expect(halt("the check failed")).toMatch(/Writes will be stopped once job/);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
    release();
    // Its `finally`: settle first, then flush.
    await gate.settled();
    expect(rollbackOf(job(id))!.state).toBe("done");
    expect(halt.flush()).toMatch(/Writes stopped in the panel/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });
});

describe("an IPv6 undo after a restart", () => {
  const slow = () => overrideLimits({ rollbackConfirmMs: 60_000, ipv6RollbackConfirmMs: 60_000 });
  const merge = (a: any, b: any): any =>
    a && b && typeof a === "object" && typeof b === "object"
      ? Object.fromEntries(
          [...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [
            k,
            k in b ? merge(a[k], b[k]) : a[k],
          ]),
        )
      : b;

  // Off -> on, both requests acknowledged, then the panel goes down (or goes blind) before a
  // read-back. `applied` false: the Deco acknowledged and has not applied it (yet).
  function cut(o: { applied: boolean; mode: "restart" | "blind" }) {
    const state = { cut: false, mangle: false, landed: false, sent: {} as object, id: 0 };
    let writes = 0;
    const wrap = (p: RouterPort): RouterPort => ({
      ...p,
      write: async (name, body, opts) => {
        const n = ++writes;
        if (n <= 2) state.sent = merge(state.sent, body.params);
        if (o.applied || n > 2) await p.write(name, body, opts);
        if (n === 2) state.cut = true;
      },
      read: async (name, opts) => {
        if (state.cut) {
          if (o.mode === "restart") return new Promise(() => {});
          if (job(state.id).state !== "failed") throw new Error("no answer");
          state.cut = false;
          state.mangle = true;
        }
        const r = (await p.read(name, opts)) as Record<string, any>;
        if (name !== "IPV6_GET") return r;
        if (state.landed) return merge(r, state.sent);
        return state.mangle ? { ...r, wan: { ...r.wan, dial_type: "dhcpv6" } } : r;
      },
    });
    return { state, wrap };
  }

  // `mangle`: from the restart on, the read-back shows another field stored differently.
  const restarted = async (mkGate: () => ReturnType<typeof createGate>, state: any) => {
    await vi.waitFor(() => expect(state.cut).toBe(true), { timeout: 5_000 });
    state.cut = false;
    state.mangle = true;
    const gate = mkGate();
    await gate.resume();
    await gate.settled();
    return gate;
  };

  it.each(["restart", "blind"] as const)(
    "turns IPv6 off though the Deco stores another field differently (%s)",
    async (mode) => {
      const restore = slow();
      try {
        const { state, wrap } = cut({ applied: true, mode });
        const { gate, mkGate, port, change } = await setup(OFF, {}, wrap);
        state.id = await change((s) => ({ ...s, enabled: true }));
        if (mode === "restart") {
          await restarted(mkGate, state);
        } else {
          await settle(gate, () => rollbackOf(job(state.id))?.state === "done");
        }
        state.mangle = false;
        expect(rollbackOf(job(state.id))).toMatchObject({ state: "done" });
        expect(fake!.stats.writes).toBe(3);
        expect(((await port.read("IPV6_GET")) as any).enable_ipv6).toBe(false);
        expect(policyRepo.stopped(t.db)).toBeDefined();
      } finally {
        restore();
      }
    },
    20_000,
  );

  it("with nothing to send back, watches for the change still landing and says so", async () => {
    const restore = overrideLimits({
      rollbackConfirmMs: 60_000,
      ipv6RollbackConfirmMs: 60_000,
      wanLateApplyWaitMs: 4_000,
      lanLateWatchGapMs: 20,
    });
    try {
      const { state, wrap } = cut({ applied: false, mode: "restart" });
      const { mkGate, change } = await setup(OFF, {}, wrap);
      state.id = await change((s) => ({ ...s, enabled: true }));
      await vi.waitFor(() => expect(state.cut).toBe(true), { timeout: 5_000 });
      state.cut = false;
      const gate = mkGate();
      await gate.resume();
      await vi.waitFor(() => expect(policyRepo.stopped(t.db)).toBeDefined(), { timeout: 5_000 });
      expect(policyRepo.stopped(t.db)!.reason).toMatch(/nothing was sent: check the Deco app/);
      state.landed = true;
      await gate.settled();
      expect(policyRepo.stopped(t.db)!.reason).toMatch(/landed after/);
      expect(policyRepo.stopped(t.db)!.reason).toMatch(/nothing was sent/);
      expect(fake!.stats.writes).toBe(0);
    } finally {
      restore();
    }
  });

  it("a part-way undo does not overwrite a value set in the Deco app since", async () => {
    let n = 0;
    let user = false;
    const lan = (ON as { lan: Record<string, unknown> }).lan;
    const { mkGate, change } = await setup(
      { ...ON, lan: { ...lan, assigned_type: "rdnss" } },
      {},
      (p) => ({
        ...p,
        read: async (name, o) => {
          const r = (await p.read(name, o)) as Record<string, any>;
          return name === "IPV6_GET" && user
            ? { ...r, lan: { ...r.lan, assigned_type: "dhcpv6" } }
            : r;
        },
        write: (name, body, o) =>
          name === "IPV6_SET" && ++n === 2 ? new Promise(() => {}) : p.write(name, body, o),
      }),
    );
    const id = await change((s) => ({ ...s, assignedType: "slaac" }));
    await vi.waitFor(() => expect(job(id).requestsSent).toBe(1), { timeout: 5_000 });
    user = true;
    const gate = mkGate();
    await gate.resume();
    await gate.settled();
    expect(rollbackOf(job(id))).toMatchObject({ state: "failed" });
    expect(rollbackOf(job(id))!.error).toMatch(/nothing sent/);
    expect(fake!.stats.writes).toBe(1);
    expect(policyRepo.stopped(t.db)).toBeDefined();
  });
});
