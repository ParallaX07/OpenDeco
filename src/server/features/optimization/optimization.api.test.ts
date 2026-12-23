import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SWEEP_READS } from "../../../../scripts/live/sweep.ts";
import { optimizationViewSchema } from "../../../shared/schemas/optimization.ts";
import { createApp } from "../../app.ts";
import type { Db } from "../../db/client.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { SessionUnavailableError } from "../../deco/session.ts";
import { withReadCache } from "../../deco/cachedPort.ts";
import { createLivePort, type RouterPort } from "../../deco/port.ts";
import { getEntry, type Grade } from "../../deco/registry.ts";
import { mintGateTicket } from "../../deco/ticket.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { optimizationStore } from "../../gate/optimizationStore.ts";
import { policyRepo } from "../../gate/policy.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { limits } from "../../limits.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

// Passthrough, unless a test makes the scan's bookkeeping throw.
const scanFault = vi.hoisted(() => ({ throws: false }));
vi.mock("../../gate/optimizationStore.ts", async (original) => {
  const real = await original<typeof import("../../gate/optimizationStore.ts")>();
  return {
    ...real,
    useScan: (...args: Parameters<typeof real.useScan>) => {
      if (scanFault.throws) throw new Error("the database is busy");
      return real.useScan(...args);
    },
  };
});

const SCAN = "NETWORK_OPTIMIZATION_SCAN";
const OPTIMIZE = "NETWORK_OPTIMIZATION_OPTIMIZE";

let temp: ReturnType<typeof makeTempDb>;
let db: Db;
let restore: () => void;
const grades = [SCAN, OPTIMIZE].map((n) => getEntry(n)!.grade);
const setGrades = (scan: Grade, optimize: Grade) => {
  getEntry(SCAN)!.grade = scan;
  getEntry(OPTIMIZE)!.grade = optimize;
};

beforeEach(() => {
  temp = makeTempDb();
  db = temp.db;
  restore = overrideLimits({
    optimizationWatchPollMs: 5,
    optimizationSettleMs: 0,
    optimizationPingWindowMs: 0,
    watchPingGapMs: 1,
    optimizationWatchMaxMs: 500,
    postWriteLockoutMs: 10,
    lockNeverClosedCutoffMs: 1,
    lockedPortProbeGapMs: 1,
    minRequestGapMs: 0,
    wifiReadbackSettleMs: 1,
  });
});
afterEach(() => {
  setGrades(grades[0]!, grades[1]!);
  restore();
  temp.cleanup();
});

const BAND = (channel: number, enable: boolean) => ({
  host: { enable },
  backhaul: { channel },
});

function state() {
  return {
    WIRELESS_GET: { band2_4: BAND(9, false), band5_1: BAND(153, true) },
    DEVICE_LIST_GET: {
      device_list: [
        { device_id: "main", role: "master", group_status: "connected", ip: "192.168.68.1" },
        {
          device_id: "sat",
          role: "slave",
          group_status: "connected",
          ip: "192.168.68.250",
          connection_type: ["wired"],
        },
      ],
    },
  };
}

async function setup(opts: {
  enabled?: string[];
  busy?: string;
  after?: (s: ReturnType<typeof state>) => void;
  // Runs after a read's answer was taken: what the next read shows.
  onRead?: (name: string, s: ReturnType<typeof state>) => void;
  // Default: every ping replies. null: the gate has no ping.
  ping?: ((writes: number) => "reply" | "no_reply") | null;
}) {
  // `up` false: no live link and the control port shut, for `shutPolls` probes.
  const link = { shutPolls: 0, readsWhileShut: 0 };
  const s = state();
  const reads: string[] = [];
  const scanReply = {
    value: { need_optimize: true, optimize_time: 0 } as Record<string, unknown>,
    wait: null as Promise<void> | null,
  };
  const writes: string[] = [];
  const port: RouterPort = {
    async read(name) {
      reads.push(name);
      if (link.shutPolls > 0) link.readsWhileShut++;
      if (name === SCAN) {
        await scanReply.wait;
        return scanReply.value;
      }
      const value = structuredClone(s[name as keyof typeof s]);
      opts.onRead?.(name, s);
      return value;
    },
    async write(name) {
      writes.push(name);
      s.WIRELESS_GET.band5_1.backhaul.channel = 149;
      opts.after?.(s);
    },
  };
  const session = stubSession();
  const gate = createGate({
    db,
    mode: "fake",
    port,
    session: {
      status: () =>
        (link.shutPolls > 0
          ? { ...session.status(), state: "disconnected" }
          : session.status()) as never,
      probeReachable: async () => link.shutPolls === 0 || --link.shutPolls === 0,
    },
    lockout: createLockout(),
    ping:
      opts.ping === null ? undefined : async () => (opts.ping ?? (() => "reply"))(writes.length),
    enabledAreas: opts.enabled ?? ["optimization"],
  });
  if (opts.busy) gate.busy = () => opts.busy!;
  const app = createApp(await panelEnv(), { db, port, session, gate });
  const client = authed(app, await login(app));
  const post = (path: string, body?: unknown) =>
    client(`/api/optimization/${path}`, { method: "POST", body });
  const view = async () =>
    optimizationViewSchema.parse(await (await client("/api/optimization")).json());
  return { writes, gate, post, view, reads, scanReply, link, state: s };
}

describe("network optimization", () => {
  it("refuses both while ungraded on this Deco, and the view never scans", async () => {
    setGrades("inferred", "inferred");
    const t = await setup({});
    const view = await t.view();
    expect(view.scannable.ok).toBe(false);
    expect(view.writable.ok).toBe(false);
    expect(view.bands).toEqual([
      { band: "band2_4", enabled: false, channel: 9 },
      { band: "band5_1", enabled: true, channel: 153 },
    ]);
    expect((await t.post("scan")).status).toBe(409);
    const res = await t.post("optimize", { confirm: "optimize" });
    expect(res.status).toBe(409);
    expect(t.reads).not.toContain(SCAN);
    expect(t.writes).toEqual([]);
  });

  it("scans, then optimizes once and reports the channels", async () => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({});
    expect((await t.post("optimize", { confirm: "optimize" })).status).toBe(409); // no scan yet
    const scan = await t.post("scan");
    expect(await scan.json()).toEqual({ needOptimize: true });
    expect((await t.post("optimize", { confirm: "yes" })).status).toBe(400);
    expect(t.writes).toEqual([]);

    expect((await t.post("optimize", { confirm: "optimize" })).status).toBe(202);
    await t.gate.settled();
    expect(t.writes).toHaveLength(1);
    const view = await t.view();
    expect(view.scan).toBeNull(); // used up
    expect(view.result?.before[1]?.channel).toBe(153);
    expect(view.result?.after[1]?.channel).toBe(149);
    expect(policyRepo.stopped(db)).toBeUndefined();
    // A second Optimize needs a second scan.
    expect((await t.post("optimize", { confirm: "optimize" })).status).toBe(409);
    expect(t.writes).toHaveLength(1);
  });

  it("refuses a scan with the area off, during a job, too soon, or while one runs", async () => {
    setGrades("m4-read", "m4-verified");
    const off = await setup({ enabled: [] });
    expect((await off.post("scan")).status).toBe(409);
    expect(off.reads).not.toContain(SCAN);

    const t = await setup({ busy: "a change is being applied" });
    expect((await t.post("scan")).status).toBe(409);
    expect(t.reads).not.toContain(SCAN);

    const u = await setup({});
    let release!: () => void;
    u.scanReply.wait = new Promise((r) => (release = r));
    const first = u.post("scan");
    await expect.poll(() => u.reads.includes(SCAN)).toBe(true);
    const second = await u.post("scan");
    expect(await second.json()).toMatchObject({ reason: "scanning" });
    release();
    expect((await first).status).toBe(200);
    expect(await (await u.post("scan")).json()).toMatchObject({ reason: "too_soon" });
    expect(u.reads.filter((n) => n === SCAN)).toHaveLength(1);
  });

  it("refuses Optimize on an old scan or one that found nothing", async () => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({});
    t.scanReply.value = { need_optimize: false };
    await t.post("scan");
    const none = await t.post("optimize", { confirm: "optimize" });
    expect(await none.json()).toMatchObject({ reason: "no_scan" });

    const old = Date.now() - limits.optimizationScanMaxAgeMs - 1;
    optimizationStore.setScan(
      db,
      { attemptedAt: old, answer: { at: old, result: { need_optimize: true } } },
      old,
    );
    const stale = await t.post("optimize", { confirm: "optimize" });
    expect(await stale.json()).toMatchObject({ reason: "no_scan" });
    expect(t.writes).toEqual([]);
  });

  it.each([[["band5"]], [["band2_4"]], [[]], [undefined]])(
    "refuses Optimize when a satellite's backhaul reads %j",
    async (connection) => {
      setGrades("m4-read", "m4-verified");
      const t = await setup({});
      await t.post("scan");
      Object.assign(t.state.DEVICE_LIST_GET.device_list[1]!, { connection_type: connection });
      const res = await t.post("optimize", { confirm: "optimize" });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: "Optimize is only verified with wired satellites on this Deco",
        reason: "backhaul",
      });
      await t.gate.settled();
      expect(t.writes).toEqual([]);
      expect(policyRepo.stopped(db)).toBeUndefined();
    },
  );

  type Nodes = ReturnType<typeof state>["DEVICE_LIST_GET"]["device_list"];
  it.each<[string, (list: Nodes) => Nodes]>([
    ["is empty", () => []],
    ["has no main Deco", (l) => l.slice(1)],
    ["has two main Decos", (l) => [l[0]!, ...l]],
    ["has a disconnected satellite", (l) => [l[0]!, { ...l[1]!, group_status: "disconnected" }]],
  ])("refuses Optimize when the Deco list %s", async (_what, change) => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({});
    await t.post("scan");
    t.state.DEVICE_LIST_GET.device_list = change(t.state.DEVICE_LIST_GET.device_list);
    const res = await t.post("optimize", { confirm: "optimize" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "backhaul" });
    await t.gate.settled();
    expect(t.writes).toEqual([]);
  });

  it("sends nothing when the backhaul turns to Wi-Fi before the gate's own read", async () => {
    setGrades("m4-read", "m4-verified");
    let flip = false;
    const t = await setup({
      onRead: (name, s) => {
        if (flip && name === "DEVICE_LIST_GET") {
          s.DEVICE_LIST_GET.device_list[1]!.connection_type = ["band5"];
        }
      },
    });
    await t.post("scan");
    flip = true;
    expect((await t.post("optimize", { confirm: "optimize" })).status).toBe(202);
    await t.gate.settled();
    const job = writeJobsRepo.get(db, writeJobsRepo.latestId(db))!;
    expect(job.state).toBe("failed");
    expect(job.error).toBe(
      "Optimize is only verified with wired satellites on this Deco; nothing sent",
    );
    expect(t.writes).toEqual([]);
    // Nothing went out, so writes are not stopped.
    expect(policyRepo.stopped(db)).toBeUndefined();
  });

  it("a submit that throws leaves no sole job behind", async () => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({});
    await t.post("scan");
    scanFault.throws = true;
    const res = await t.post("optimize", { confirm: "optimize" });
    scanFault.throws = false;
    expect(res.status).toBe(500);
    expect(t.gate.holdsReads()).toBe(false);
    expect(t.writes).toEqual([]);
  });

  const failing = async (after: (s: ReturnType<typeof state>) => void) => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({ after });
    await t.post("scan");
    await t.post("optimize", { confirm: "optimize" });
    await t.gate.settled();
    // Never resent, never restored.
    expect(t.writes).toHaveLength(1);
    return policyRepo.stopped(db)!.reason;
  };

  it("stops writes when a Deco that was online does not come back", async () => {
    const why = await failing((s) => {
      s.DEVICE_LIST_GET.device_list[1]!.group_status = "disconnected";
    });
    expect(why).toContain("have not come back");
  });

  it("wants a Deco that replied to a ping before Optimize to reply again", async () => {
    setGrades("m4-read", "m4-verified");
    const gone = await setup({ ping: (writes) => (writes === 0 ? "reply" : "no_reply") });
    expect((await optimizeOnce(gone)).state).toBe("failed");
    expect(policyRepo.stopped(db)!.reason).toContain("have not come back");
    policyRepo.clear(db);
    optimizationStore.setScan(db, { attemptedAt: 0, answer: null }, 0);
  });

  it.each([
    ["never replied", () => "no_reply" as const],
    ["a host that cannot ping", null],
  ])("is done but unproven when %s", async (_what, ping) => {
    setGrades("m4-read", "m4-verified");
    const job = await optimizeOnce(await setup({ ping }));
    expect(job.state).toBe("done");
    expect(job.error).toMatch(/^unproven: 2 Deco/);
    expect(policyRepo.stopped(db)).toBeFalsy();
  });

  // The audit's case: gone for longer than the settle time while the list says connected.
  it("waits out a silent Deco, and never finishes clean before the ping window", async () => {
    setGrades("m4-read", "m4-verified");
    restore();
    restore = overrideLimits({
      optimizationWatchPollMs: 5,
      optimizationSettleMs: 0,
      optimizationPingWindowMs: 120,
      watchPingGapMs: 1,
      optimizationWatchMaxMs: 1_000,
      postWriteLockoutMs: 10,
      lockNeverClosedCutoffMs: 1,
      lockedPortProbeGapMs: 1,
      minRequestGapMs: 0,
      wifiReadbackSettleMs: 1,
    });
    let back = 0;
    const t = await setup({
      ping: (writes) => {
        if (writes === 0) return "reply";
        back ||= Date.now() + 250;
        return Date.now() < back ? "no_reply" : "reply";
      },
    });
    const from = Date.now();
    const job = await optimizeOnce(t);
    expect(job).toMatchObject({ state: "done" });
    expect(job.error ?? "").not.toMatch(/unproven/);
    expect(Date.now() - from).toBeGreaterThanOrEqual(250);

    optimizationStore.setScan(db, { attemptedAt: 0, answer: null }, 0);
    const quick = await setup({});
    const start = Date.now();
    await optimizeOnce(quick);
    expect(Date.now() - start).toBeGreaterThanOrEqual(120);
  });

  it("an unanswered Optimize is still watched, not sent again, and writes stop", async () => {
    const why = await failing(() => {
      throw new Error("the link dropped");
    });
    expect(why).toContain("no clear answer");
    expect(why).toContain("band5_1 149");
  });

  const optimizeOnce = async (t: Awaited<ReturnType<typeof setup>>) => {
    await t.post("scan");
    await t.post("optimize", { confirm: "optimize" });
    await t.gate.settled();
    return writeJobsRepo.get(db, writeJobsRepo.latestId(db))!;
  };

  it("waits out the scan's own optimize_time, but never past the watch", async () => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({});
    t.scanReply.value = { need_optimize: true, optimize_time: 0.2 };
    const from = Date.now();
    expect((await optimizeOnce(t)).state).toBe("done");
    expect(Date.now() - from).toBeGreaterThanOrEqual(200);

    const u = await setup({});
    u.scanReply.value = { need_optimize: true, optimize_time: 3600 };
    optimizationStore.setScan(db, { attemptedAt: 0, answer: null }, 0);
    expect((await optimizeOnce(u)).state).toBe("done");
  });

  it("does not read while there is no link and the port is shut", async () => {
    setGrades("m4-read", "m4-verified");
    const t: Awaited<ReturnType<typeof setup>> = await setup({
      after: () => (t.link.shutPolls = 3),
    });
    expect((await optimizeOnce(t)).state).toBe("done");
    expect(t.link.readsWhileShut).toBe(0);
    expect(t.link.shutPolls).toBe(0);
  });

  it("does not take unchanged channels as proof, and names other fields that changed", async () => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({
      after: (s) => {
        s.WIRELESS_GET.band5_1.backhaul.channel = 153;
        Object.assign(s.WIRELESS_GET.band5_1.host, { password: "another secret" });
        Object.assign(s.WIRELESS_GET.band2_4, { radio: { channel: "6" } });
      },
    });
    const job = await optimizeOnce(t);
    expect(job.state).toBe("done");
    expect(job.error).toContain("The Deco kept the same channels");
    expect(job.error).toContain("band5_1.host.password");
    expect(job.error).not.toContain("another secret");
    expect((await t.view()).result?.changed).toEqual([
      "band2_4.radio.channel",
      "band5_1.host.password",
    ]);
  });

  it("queues nothing behind a scan, or behind one that never answered", async () => {
    setGrades("m4-read", "m4-verified");
    const hold = overrideLimits({ optimizationScanHoldMs: 100, optimizationScanMinGapMs: 0 });
    const t = await setup({});
    let fail!: (err: Error) => void;
    t.scanReply.wait = new Promise((_, reject) => (fail = reject));
    const spec = () =>
      t.gate.submit({
        area: "optimization",
        write: OPTIMIZE,
        read: "WIRELESS_GET",
        body: { operation: "", params: {} },
        paths: [],
        confirm: "optimize",
      });
    const scan = t.post("scan");
    await expect.poll(() => t.reads.includes(SCAN)).toBe(true);
    expect(spec).toThrowError(/scan is running/);
    expect(t.gate.busy()).toContain("scan is running"); // what a speed test asks
    fail(new Error("request timed out"));
    expect((await scan).status).toBe(409);
    expect(spec).toThrowError(/did not answer/);
    await expect.poll(() => t.gate.busy()).toBeNull();
    expect(t.writes).toEqual([]);
    hold();
  });

  it("a scan refused before sending keeps the last answer and starts no gap", async () => {
    setGrades("m4-read", "m4-verified");
    const t = await setup({});
    const old = Date.now() - limits.optimizationScanMinGapMs - 1;
    const stored = { attemptedAt: old, answer: { at: old, result: { need_optimize: true } } };
    optimizationStore.setScan(db, stored, old);
    t.scanReply.wait = Promise.reject(new SessionUnavailableError("released_for_app", "released"));
    t.scanReply.wait.catch(() => {});
    expect((await t.post("scan")).status).toBe(409);
    expect(optimizationStore.scan(db)).toEqual(stored);
    expect(t.gate.busy()).toBeNull();
  });

  it("stops writes when a main-network band switch moved", async () => {
    const why = await failing((s) => {
      s.WIRELESS_GET.band2_4.host.enable = true;
    });
    expect(why).toContain("on/off changed");
  });
});

describe("the scan is an action, never a plain read", () => {
  it("is refused below m4-read by the port, and never answered from the cache", async () => {
    setGrades("inferred", "inferred");
    const session = { read: vi.fn(async () => ({ error_code: 0, result: {} })), write: vi.fn() };
    const port = createLivePort(session);
    await expect(port.read(SCAN)).rejects.toMatchObject({ reason: "unverified" });
    expect(session.read).not.toHaveBeenCalled();

    let locked = false;
    const cached = withReadCache(port, { locked: () => locked });
    await cached.read(SCAN, { allowUnverified: true });
    locked = true;
    await expect(cached.read(SCAN, { allowUnverified: true })).rejects.toThrow("busy");
    expect(session.read).toHaveBeenCalledTimes(1);
  });

  it("is left out of the read sweep", () => {
    expect(SWEEP_READS.map((e) => e.name)).not.toContain(SCAN);
  });

  it("Optimize goes out with no body of the panel's", async () => {
    const session = { read: vi.fn(), write: vi.fn() };
    const port = createLivePort(session);
    const opts = {
      ticket: mintGateTicket({ area: "optimization", jobId: 1 }),
      allowUnverified: true,
    };
    await expect(
      port.write(OPTIMIZE, { operation: "set", params: {} }, opts),
    ).rejects.toMatchObject({ reason: "bad_body" });
    expect(session.write).not.toHaveBeenCalled();
  });
});
