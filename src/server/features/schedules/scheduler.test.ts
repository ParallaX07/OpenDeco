import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ScheduleAction } from "../../../shared/schemas/schedules.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { macHash } from "../../repos/deviceMetaRepo.ts";
import { GateRefusedError, policyRepo } from "../../gate/policy.ts";
import { limits } from "../../limits.ts";
import { schedulesRepo } from "../../repos/schedulesRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { panelEnv } from "../../testing/panel.ts";
import { createWiring } from "../../wiring.ts";
import { createReads } from "../reads.ts";
import { nextRun } from "./nextRun.ts";
import { LIVE_SCHEDULE_ACTIONS } from "./actions.ts";
import { createScheduler } from "./scheduler.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { testDeco } from "../../testing/scheduleDeco.ts";

// The wiring asks the OS which device the panel runs on, and refuses a block when that is not
// on the Deco's LAN: give it an address there, whatever network the tests run on.
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => ({
    eth0: [{ address: HOST_IP, family: "IPv4", internal: false, mac: "02:00:00:00:00:09" }],
  }),
}));

const PHONE = "MAC-00000014";
const HOST_IP = "192.168.68.2";
const ALL = [0, 1, 2, 3, 4, 5, 6];
// A Tuesday, 12:00 UTC.
const START = Date.parse("2026-12-22T12:00:00Z");

let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
beforeEach(() => {
  t = makeTempDb();
  restore = overrideLimits({
    postWriteLockoutMs: 50,
    lockNeverClosedCutoffMs: 5,
    lockedPortProbeGapMs: 2,
    minRequestGapMs: 0,
  });
});
afterEach(() => {
  restore();
  t.cleanup();
});

function mk(areas = ["wifi", "clients"], mode: "fake" | "live" | "none" = "fake") {
  const deco = testDeco(t.db, areas, WRITE_APPLIERS);
  const clock = { t: START, mono: 0 };
  const probe = { ok: true, wakes: 0 };
  const host = { macs: new Set<string>(), ips: new Set([HOST_IP]) };
  // Called on every wait, so a test can free the Deco part-way.
  const hooks = { onWait: () => {} };
  const scheduler = createScheduler({
    db: t.db,
    reads: createReads({ port: deco.port, session: { status: deco.status } }),
    gate: deco.gate,
    session: { status: deco.status, probeReachable: async () => probe.ok },
    wake: async () => {
      probe.wakes++;
      deco.session.over = {};
    },
    mono: () => clock.mono,
    lockout: deco.lockout,
    enabledAreas: areas,
    mode: mode === "none" ? undefined : mode,
    host: () => host,
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
      clock.mono += ms;
      hooks.onWait();
    },
  });
  return { deco, clock, host, hooks, probe, scheduler };
}

function add(
  action: ScheduleAction,
  over: { target?: string; creator?: string; nextRunAt?: number } = {},
) {
  return schedulesRepo.insert(t.db, {
    action,
    targetHash: over.target ? macHash(over.target) : null,
    creatorHash: over.creator ? macHash(over.creator) : null,
    daysJson: JSON.stringify(ALL),
    minutes: 12 * 60,
    zone: "UTC",
    nextRunAt: over.nextRunAt ?? START,
    createdAt: START,
    updatedAt: START,
  });
}

const last = (id: number) => schedulesRepo.lastRun(t.db, id)!;

describe("scheduler", () => {
  it("sends the guest write once at its time and moves to tomorrow", async () => {
    const { deco, scheduler, clock } = mk();
    const s = add("guest_on");
    await scheduler.tick();
    expect(last(s.id)).toMatchObject({ status: "done", dueAt: START });
    expect(deco.sent.map((x) => x.name)).toEqual(["WIRELESS_SET"]);
    expect(schedulesRepo.get(t.db, s.id)!.nextRunAt).toBe(nextRun(ALL, 720, "UTC", START));
    clock.t += 60_000;
    await scheduler.tick();
    expect(deco.sent).toHaveLength(1);
  });

  it("sends nothing when the Deco is already in that state", async () => {
    const { deco, scheduler } = mk();
    const off = add("guest_off");
    const un = add("unblock", { target: PHONE });
    await scheduler.tick();
    expect([last(off.id).status, last(un.id).status]).toEqual(["already_so", "already_so"]);
    expect(deco.sent).toEqual([]);
  });

  it("runs two schedules of the same minute one after the other", async () => {
    const { deco, scheduler } = mk();
    const a = add("guest_on");
    const b = add("block", { target: PHONE });
    await scheduler.tick();
    expect([last(a.id).status, last(b.id).status]).toEqual(["done", "done"]);
    expect(deco.sent.map((x) => x.name)).toEqual(["WIRELESS_SET", "CLIENT_LIST_BLOCK"]);
  });

  it("records a run found too late as missed, and does not catch up", async () => {
    const { deco, scheduler, clock } = mk();
    const s = add("guest_on");
    clock.t = START + 3 * 24 * 3_600_000; // three days off
    clock.t += limits.scheduleGraceMs + 1;
    await scheduler.tick();
    expect(last(s.id)).toMatchObject({ status: "missed", dueAt: START });
    expect(deco.sent).toEqual([]);
    expect(deco.reads).toEqual([]);
    expect(schedulesRepo.get(t.db, s.id)!.nextRunAt).toBeGreaterThan(clock.t);
    expect(schedulesRepo.recentRuns(t.db, 10)).toHaveLength(1);
  });

  it("waits within the grace window and runs once the Deco is free", async () => {
    const { deco, scheduler, hooks } = mk();
    deco.session.over = { state: "released_for_app" };
    hooks.onWait = () => (deco.session.over = {});
    const s = add("guest_on");
    await scheduler.tick();
    expect(last(s.id).status).toBe("done");
  });

  it.each([
    [{ state: "released_for_app" as const }, /released for the Deco app/],
    [{ state: "login_locked" as const }, /login is locked/],
    [{ readOnly: true, readOnlyReason: "firmware differs" }, /read-only: firmware differs/],
  ])("skips after the grace window, without reading the Deco: %o", async (over, why) => {
    const { deco, scheduler } = mk();
    deco.session.over = over;
    const s = add("guest_on");
    await scheduler.tick();
    expect(last(s.id).status).toBe("skipped");
    expect(last(s.id).detail).toMatch(why);
    expect(deco.reads).toEqual([]);
    expect(deco.sent).toEqual([]);
  });

  it("skips while writes are stopped, and while the area is off", async () => {
    const stopped = mk();
    policyRepo.stop(t.db, { reason: "a failed verify", jobId: 1, at: START });
    const a = add("guest_on");
    await stopped.scheduler.tick();
    expect(last(a.id)).toMatchObject({ status: "skipped" });
    expect(last(a.id).detail).toMatch(/Writes are stopped/);
    expect(stopped.deco.sent).toEqual([]);
    policyRepo.clear(t.db);

    const off = mk(["clients"]);
    const b = add("guest_on");
    await off.scheduler.tick();
    expect(last(b.id).detail).toMatch(/Writes for "wifi" are off/);
    expect(off.deco.sent).toEqual([]);
  });

  it("never sends a run again after a restart between persist and send", async () => {
    const { deco, scheduler } = mk();
    // Crashed after the run row was written, before nextRunAt moved on.
    const s = add("guest_on");
    schedulesRepo.insertRun(t.db, { scheduleId: s.id, dueAt: START });
    scheduler.start();
    await scheduler.tick();
    scheduler.stop();
    expect(last(s.id)).toMatchObject({ status: "skipped" });
    expect(last(s.id).detail).toMatch(/restarted/);
    expect(deco.sent).toEqual([]);
    expect(schedulesRepo.get(t.db, s.id)!.nextRunAt).toBeGreaterThan(START);

    // Crashed while sending: unknown, never repeated.
    const u = add("guest_on", { nextRunAt: START + 3_600_000 });
    schedulesRepo.insertRun(t.db, { scheduleId: u.id, dueAt: START, status: "sending" });
    scheduler.start();
    scheduler.stop();
    expect(last(u.id).status).toBe("unknown");
  });

  it("never blocks the device that made the schedule", async () => {
    const { deco, scheduler } = mk();
    const s = add("block", { target: PHONE, creator: PHONE });
    await scheduler.tick();
    expect(last(s.id)).toMatchObject({ status: "failed" });
    expect(last(s.id).detail).toMatch(/made the schedule/);
    expect(deco.sent).toEqual([]);
  });

  it("never blocks the panel host, as it is when the run fires", async () => {
    const { deco, scheduler, host } = mk();
    const s = add("block", { target: PHONE });
    const entry = deco.get("CLIENT_LIST_GET").client_list.find((c: any) => c.mac === PHONE);
    // A real MAC shape, so the host identity can name it.
    entry.mac = "AA-BB-CC-DD-EE-14";
    schedulesRepo.update(t.db, s.id, { targetHash: macHash(entry.mac) });
    host.macs.add("aabbccddee14");
    await scheduler.tick();
    expect(last(s.id).detail).toMatch(/running Deco Panel/);
    expect(deco.sent).toEqual([]);
  });

  it("pauses a schedule that keeps failing, with the reason", async () => {
    const { scheduler, clock } = mk();
    const s = add("block", { target: PHONE, creator: PHONE });
    for (let i = 0; i < limits.scheduleMaxFailures; i++) {
      clock.t = schedulesRepo.get(t.db, s.id)!.nextRunAt!;
      await scheduler.tick();
    }
    const row = schedulesRepo.get(t.db, s.id)!;
    expect(row.enabled).toBe(false);
    expect(row.pausedReason).toMatch(/Paused after 3 failed runs.*made the schedule/);
  });

  // The guest action reads twice: the runner's own look, then the feature action's
  // read just before it submits. `during` runs inside that second read.
  function beforeSubmit(deco: ReturnType<typeof testDeco>, during: () => void) {
    const read = deco.port.read.bind(deco.port);
    let n = 0;
    deco.port.read = async (name) => {
      if (name === "WIRELESS_GET" && ++n === 2) during();
      return read(name);
    };
  }

  it("does not submit into a change that started during the action's own read", async () => {
    const { deco, scheduler, hooks } = mk();
    let watched = false;
    deco.gate.busy = () => (watched ? "a change is waiting for Keep Changes" : null);
    const sentWhileWatched: boolean[] = [];
    const write = deco.port.write.bind(deco.port);
    deco.port.write = (...args) => {
      sentWhileWatched.push(watched);
      return write(...args);
    };
    const s = add("guest_on");
    let marked = "";
    beforeSubmit(deco, () => {
      watched = true;
      marked = last(s.id).status;
    });
    hooks.onWait = () => (watched = false);
    await scheduler.tick();
    // Not yet "sending": a restart here would not call the run unknown.
    expect(marked).toBe("pending");
    expect(sentWhileWatched).toEqual([false]);
    expect(last(s.id).status).toBe("done");
  });

  it("waits, not fails, when the gate itself refuses as busy", async () => {
    const { deco, scheduler } = mk();
    const submit = deco.gate.submit.bind(deco.gate);
    let refusals = 1;
    deco.gate.submit = (spec) => {
      if (refusals-- > 0) throw new GateRefusedError("busy", "a Wi-Fi scan is running");
      return submit(spec);
    };
    const s = add("guest_on");
    await scheduler.tick();
    expect(last(s.id).status).toBe("done");
    expect(schedulesRepo.get(t.db, s.id)!.failures).toBe(0);
  });

  it("wakes an unreachable session only when idle and the port answers", async () => {
    for (const [busy, ok, wakes] of [
      ["a change is being applied", true, 0],
      [null, false, 0],
      [null, true, 1],
    ] as const) {
      const { deco, scheduler, probe, clock } = mk();
      deco.session.over = { state: "unreachable" };
      deco.gate.busy = () => busy;
      probe.ok = ok;
      const s = add("guest_off", { nextRunAt: START });
      clock.t = START;
      await scheduler.tick();
      expect(probe.wakes).toBe(wakes);
      expect(last(s.id).status).toBe(wakes ? "already_so" : "skipped");
      schedulesRepo.remove(t.db, s.id);
    }
  });

  it("gives up after the grace window even if the wall clock steps back", async () => {
    const { deco, scheduler, hooks, clock } = mk();
    deco.session.over = { state: "released_for_app" };
    let waits = 0;
    hooks.onWait = () => {
      clock.t = START - 3_600_000;
      // Free again only long after the window, by the monotonic clock.
      if (++waits === 40) deco.session.over = {};
    };
    const s = add("guest_on");
    await scheduler.tick();
    expect(last(s.id).status).toBe("skipped");
    expect(deco.sent).toEqual([]);
  });

  it("pauses an unreadable row and still runs the others", async () => {
    const { deco, scheduler } = mk();
    const zone = add("guest_on");
    const days = add("guest_on");
    const action = add("guest_on");
    const good = add("guest_on");
    schedulesRepo.update(t.db, zone.id, { zone: "Mars/Olympus" });
    schedulesRepo.update(t.db, days.id, { daysJson: "nonsense" });
    schedulesRepo.update(t.db, action.id, { action: "reboot" as ScheduleAction });
    await scheduler.tick();
    for (const bad of [zone, days, action]) {
      const row = schedulesRepo.get(t.db, bad.id)!;
      expect(row.enabled).toBe(false);
      expect(row.pausedReason).toMatch(/can't be read/);
    }
    expect(last(good.id).status).toBe("done");
    expect(deco.sent).toHaveLength(1);
  });

  it("allows exactly these four to run unattended on a real Deco", () => {
    expect([...LIVE_SCHEDULE_ACTIONS]).toEqual(["guest_on", "guest_off", "block", "unblock"]);
  });

  it("in live mode sends each due run exactly once", async () => {
    // "live" and a missing mode; the Deco here is the in-memory one either way.
    for (const mode of ["live", "none"] as const) {
      const { deco, scheduler, clock } = mk(["wifi", "clients"], mode);
      // Two ticks, a minute apart, for one schedule of each action, in an order that
      // gives every one something to change.
      for (const [action, write] of [
        ["guest_on", "WIRELESS_SET"],
        ["guest_off", "WIRELESS_SET"],
        ["block", "CLIENT_LIST_BLOCK"],
        ["unblock", "BLOCKED_LIST_UNBLOCK"],
      ] as const) {
        const before = deco.sent.length;
        const s = add(action, {
          ...((action === "block" || action === "unblock") && { target: PHONE }),
          nextRunAt: clock.t,
        });
        await scheduler.tick();
        clock.t += 60_000;
        await scheduler.tick();
        expect(last(s.id).status).toBe("done");
        expect(deco.sent.slice(before).map((x) => x.name)).toEqual([write]);
        await deco.gate.settled();
      }
    }
  });

  it("in live mode sends nothing while writes are stopped, its area is off or after a restart", async () => {
    const stopped = mk(["wifi", "clients"], "live");
    policyRepo.stop(t.db, { reason: "a failed verify", jobId: 1, at: START });
    const a = add("guest_on");
    await stopped.scheduler.tick();
    expect(last(a.id).detail).toMatch(/Writes are stopped/);
    policyRepo.clear(t.db);

    const off = mk(["clients"], "live");
    const b = add("guest_on");
    await off.scheduler.tick();
    expect(last(b.id).detail).toMatch(/Writes for "wifi" are off/);

    const cut = mk(["wifi", "clients"], "live");
    const c = add("guest_on", { nextRunAt: START + 3_600_000 });
    schedulesRepo.insertRun(t.db, { scheduleId: c.id, dueAt: START, status: "sending" });
    cut.scheduler.start();
    cut.scheduler.stop();
    expect(last(c.id).status).toBe("unknown");
    expect([stopped.deco.sent, off.deco.sent, cut.deco.sent]).toEqual([[], [], []]);
  });

  it.each([
    ["an open network", "encryption_mode", "none"],
    ["local access allowed", "host_isolation", false],
  ])("never turns the Guest Network on with %s, but still turns it off", async (_, key, value) => {
    const { deco, scheduler } = mk(["wifi", "clients"], "live");
    deco.get("WIRELESS_GET").band5_1.guest[key] = value;
    const on = add("guest_on");
    await scheduler.tick();
    expect(last(on.id)).toMatchObject({ status: "failed" });
    expect(last(on.id).detail).toMatch(/WPA2 with Allow Local Access off/);
    expect(deco.sent).toEqual([]);
    deco.get("WIRELESS_GET").band5_1.guest.enable = true;
    const off = add("guest_off");
    await scheduler.tick();
    expect(last(off.id).status).toBe("done");
  });

  it("sends nothing when the network is opened between the look and the gate's read", async () => {
    const { deco, scheduler } = mk(["wifi", "clients"], "live");
    const read = deco.port.read.bind(deco.port);
    let n = 0;
    deco.port.read = async (name) => {
      // The third read of it is the gate's own: the plan's and the action's came first.
      if (name === "WIRELESS_GET" && ++n === 3) {
        deco.get("WIRELESS_GET").band2_4.guest.encryption_mode = "none";
      }
      return read(name);
    };
    const s = add("guest_on");
    await scheduler.tick();
    expect(last(s.id).status).toBe("failed");
    expect(last(s.id).detail).toMatch(/no longer holds/);
    expect(deco.sent).toEqual([]);
  });

  it("records unknown, not failed, for an error after the gate took the write", async () => {
    const { deco, scheduler } = mk();
    const s = add("guest_on");
    const real = schedulesRepo.updateRun.bind(schedulesRepo);
    const spy = vi.spyOn(schedulesRepo, "updateRun").mockImplementation((db, id, set) => {
      if (set.jobId !== undefined) throw new Error("disk full");
      real(db, id, set);
    });
    await scheduler.tick();
    spy.mockRestore();
    await deco.gate.settled();
    expect(last(s.id).status).toBe("unknown");
    expect(deco.sent).toHaveLength(1);
    expect(schedulesRepo.get(t.db, s.id)!.failures).toBe(0);
  });

  it("runs against the fake Deco from the server's own wiring", async () => {
    const env = await panelEnv({ DECO_WRITES: "clients" });
    const s = add("block", { target: PHONE, nextRunAt: Date.now() });
    const wiring = await createWiring(env, t.db);
    try {
      await vi.waitFor(() => expect(last(s.id)?.finishedAt).toEqual(expect.any(Number)), 10_000);
      expect(last(s.id)).toMatchObject({ status: "done", detail: null });
      await wiring.gate.settled();
    } finally {
      await wiring.close();
    }
  }, 20_000);
});
