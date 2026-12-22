// QoS, High Priority and the Monthly Report against an in-memory Deco fed from the fixtures.

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { clientDetailViewSchema } from "../../../shared/schemas/clients.ts";
import { qosViewSchema } from "../../../shared/schemas/qos.ts";
import { reportViewSchema } from "../../../shared/schemas/report.ts";
import { createApp } from "../../app.ts";
import { snapshots } from "../../db/schema.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry, REGISTRY } from "../../deco/registry.ts";
import { createGate } from "../../gate/jobs.ts";
import type { ConnectivityResult } from "../../../shared/schemas/connectivity.ts";
import { createLockout } from "../../gate/lockout.ts";
import { policyRepo } from "../../gate/policy.ts";
import { RouterRejectedError } from "../../deco/transport.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";
import { setPriority } from "../clients/settings.ts";
import { createReads } from "../reads.ts";
import { setReportEnabled } from "../report/report.ts";
import { buildBandwidth, setBandwidth } from "./qos.ts";

const fixtures = loadFixtures();
const OK = { checkedAt: 1, ok: true, steps: [] };
const DEVICE = "MAC-00000013"; // online, priority off
const HOST = () => ({ macs: new Set<string>(), ips: new Set(["192.168.68.2"]) });
const who = { requesterIp: "127.0.0.1" };

function memoryDeco() {
  const state = new Map<string, any>();
  const reads: string[] = [];
  const sent: { name: string; body: WriteBody }[] = [];
  const flags: {
    ignoreWrites: boolean;
    rejectWith?: number;
    mangle?: (state: Map<string, any>) => void;
  } = { ignoreWrites: false };
  const get = (name: string) => {
    if (!state.has(name))
      state.set(name, structuredClone(fixtures.reads.get(getEntry(name)!.opcode)));
    return state.get(name);
  };
  const port: RouterPort = {
    async read(name) {
      await Promise.resolve();
      reads.push(name);
      return structuredClone(get(name));
    },
    async write(name, body) {
      sent.push({ name, body: structuredClone(body) });
      if (flags.ignoreWrites) return;
      if (flags.rejectWith) throw new RouterRejectedError(0x4013, flags.rejectWith, undefined);
      const applier = WRITE_APPLIERS[getEntry(name)!.opcode]!;
      const readName = REGISTRY.find((e) => e.opcode === applier.read)!.name;
      state.set(
        readName,
        applier.apply(structuredClone(get(readName)), structuredClone(body.params) as never),
      );
      // The Deco does something else than asked, once.
      flags.mangle?.(state);
      flags.mangle = undefined;
    },
  };
  return { port, reads, sent, get, flags };
}

let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
beforeEach(() => {
  t = makeTempDb();
  restore = overrideLimits({
    postWriteLockoutMs: 200,
    lockNeverClosedCutoffMs: 10,
    lockedPortProbeGapMs: 5,
    minRequestGapMs: 0,
    rollbackCheckSettleMs: 20,
    rollbackCheckRetryMs: 5,
  });
});
afterEach(() => {
  restore();
  t.cleanup();
});

async function mk(
  opts: {
    areas?: string[];
    production?: boolean;
    lineDown?: boolean;
    wrap?: (p: RouterPort) => RouterPort;
    deco?: ReturnType<typeof memoryDeco>;
  } = {},
) {
  const deco = opts.deco ?? memoryDeco();
  const session = stubSession();
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: opts.wrap?.(deco.port) ?? deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas: opts.areas ?? ["qos", "report", "clients"],
    allowUnverified: opts.production ? undefined : true, // tests only
    connectivityCheck: async (): Promise<ConnectivityResult> =>
      opts.lineDown
        ? { checkedAt: 1, ok: false, steps: [{ step: "gateway_ping", status: "fail", detail: "" }] }
        : OK,
  });
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: deco.port,
    session,
    gate,
    hostIdentity: HOST,
    requestIp: () => who.requesterIp,
    neighbourMac: () => undefined,
  });
  const api = authed(app, await login(app));
  const reads = createReads({ port: deco.port, session });
  // What the live script does: the unverified shapes, with explicit approval.
  const deps = { reads, gate, db: t.db, host: HOST, verifiedShapes: true };
  return { api, deco, gate, deps };
}

const qosSet = (deco: ReturnType<typeof memoryDeco>) =>
  Object.assign(deco.get("BANDWIDTH_GET"), {
    enable: true,
    has_set_bandwidth: true,
    upstream_bandwidth: 20_480,
    downstream_bandwidth: 40_960,
  });

const done = async (id: number) => {
  for (let i = 0; i < 600; i++) {
    const job = writeJobsRepo.get(t.db, id)!;
    if (["done", "failed", "restored"].includes(job.state)) return job;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("job did not finish");
};
const until = async (test: () => boolean) => {
  for (let i = 0; i < 600 && !test(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(test()).toBe(true);
};
const idOf = (r: Awaited<ReturnType<typeof setBandwidth>>) => {
  if (!r.ok) throw new Error(r.error);
  return r.jobId;
};

describe("the panel's own refusals", () => {
  const rates = { downMbps: 100, upMbps: 50, confirm: "qos" };
  it.each([
    ["turning QoS on", false, "/api/qos/bandwidth", { enable: true, ...rates }],
    ["rates saved with QoS off", false, "/api/qos/bandwidth", { enable: false, ...rates }],
    ["turning QoS off", true, "/api/qos/bandwidth", { enable: false, confirm: "qos" }],
    ["the report switch", true, "/api/report/setting", { enable: false }],
    ["Always priority", true, `/api/clients/${DEVICE}/priority`, { seconds: -1 }],
    ["2 hours of priority", true, `/api/clients/${DEVICE}/priority`, { seconds: 7200 }],
    ["4 hours of priority", true, `/api/clients/${DEVICE}/priority`, { seconds: 14_400 }],
  ])("%s is not verified, so nothing is sent", async (_, on, path, body) => {
    const { api, deco } = await mk({ production: true });
    if (on) qosSet(deco);
    const res = await api(path, { method: "POST", body });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringMatching(/not |unconfirmed/i) });
    expect(deco.sent).toEqual([]);
  });

  it("the gate refuses the untested shapes whoever submits them", async () => {
    const { gate, deco } = await mk({ production: true });
    const read = structuredClone(qosSet(deco));
    const bandwidth = (enable: boolean) => () =>
      gate.submit({
        area: "qos",
        write: "BANDWIDTH_SET",
        read: "BANDWIDTH_GET",
        body: buildBandwidth(read, { enable, up: 10_240, down: 10_240 }),
        paths: ["enable"],
        confirm: "qos",
      });
    expect(bandwidth(false)).toThrowError(/below m4-verified/);
    // On from off only shows against the gate's own read.
    deco.get("BANDWIDTH_GET").enable = false;
    const job = await bandwidth(true)().finished;
    expect(job).toMatchObject({ state: "failed", error: expect.stringMatching(/Deco app/) });
    expect(deco.sent).toEqual([]);
  });

  it("validates the request", async () => {
    const { api } = await mk();
    for (const body of [
      { enable: true, downMbps: 0.5, upMbps: 50 },
      { enable: true, downMbps: 100 },
      { enable: true, downMbps: 100, upMbps: 1001 },
    ]) {
      expect((await api("/api/qos/bandwidth", { method: "POST", body })).status).toBe(400);
    }
  });

  it("refuses with the area off", async () => {
    const { deps, deco } = await mk({ areas: ["led"] });
    const r = await setBandwidth(deps, { enable: true, downMbps: 10, upMbps: 10, confirm: "qos" });
    expect(r).toMatchObject({ ok: false, reason: "area_off" });
    expect(await setReportEnabled(deps, { enable: false })).toMatchObject({ reason: "area_off" });
    expect(deco.sent).toEqual([]);
  });

  it("the gate itself refuses a rate under 1 Mbps, above the maximum or without the word", async () => {
    const { gate, deco } = await mk();
    const read = deco.get("BANDWIDTH_GET");
    const submit =
      (up: number, confirm = "qos") =>
      () =>
        gate.submit({
          area: "qos",
          write: "BANDWIDTH_SET",
          read: "BANDWIDTH_GET",
          body: buildBandwidth(read, { enable: true, up, down: 10_240 }),
          paths: ["enable"],
          confirm,
        });
    expect(submit(100)).toThrowError(/under 1 Mbps/);
    expect(submit(2_000_000)).toThrowError(/maximum/);
    expect(submit(10_240, "yes")).toThrowError(/confirmation word/);
    // A maximum the caller made up does not pass the fresh read.
    const job = await gate.submit({
      area: "qos",
      write: "BANDWIDTH_SET",
      read: "BANDWIDTH_GET",
      body: buildBandwidth(
        { ...read, upstream_bandwidth_max: 9_000_000 },
        { enable: true, up: 2_000_000, down: 10_240 },
      ),
      paths: ["enable"],
      confirm: "qos",
    }).finished;
    expect(job.state).toBe("failed");
    expect(deco.sent).toEqual([]);
  });
});

describe("QoS bandwidth", () => {
  it("shows the stored 100 as not set, and will not turn on without rates", async () => {
    const { api, deps, deco } = await mk();
    const view = qosViewSchema.parse(await (await api("/api/qos")).json());
    expect(view.bandwidth).toEqual({
      enabled: false,
      downMbps: null,
      upMbps: null,
      maxDownMbps: 1000,
      maxUpMbps: 1000,
    });
    expect(await setBandwidth(deps, { enable: true, confirm: "qos" })).toMatchObject({
      reason: "not_set",
    });
    expect(deco.sent).toEqual([]);
  });

  it("is watched, and a revert from not set switches off without writing the 100 back", async () => {
    const { deps, deco, gate } = await mk();
    const id = idOf(
      await setBandwidth(deps, { enable: true, downMbps: 100, upMbps: 50, confirm: "qos" }),
    );
    expect((await done(id)).state).toBe("done");
    expect(deco.sent[0]!.body.params).toEqual({
      enable: true,
      has_set_bandwidth: true,
      bandwidth_mode: "custom",
      downstream_bandwidth: 102_400,
      upstream_bandwidth: 51_200,
      downstream_bandwidth_max: 1_024_000,
      upstream_bandwidth_max: 1_024_000,
    });
    expect(writeJobsRepo.get(t.db, id)!.rollbackState).toBe("pending");
    await until(() => writeJobsRepo.get(t.db, id)!.rollbackDeadline !== null);
    await gate.revertChanges(id);
    await done(writeJobsRepo.get(t.db, id)!.rollbackJobId!);
    expect(deco.sent).toHaveLength(2);
    expect(deco.sent[1]!.body.params).toMatchObject({
      enable: false,
      upstream_bandwidth: 51_200,
      downstream_bandwidth: 102_400,
    });
    expect(deco.get("BANDWIDTH_GET")).toMatchObject({ enable: false, has_set_bandwidth: true });
  });

  it("a revert puts back rates that were set", async () => {
    const { deps, deco, gate } = await mk();
    Object.assign(deco.get("BANDWIDTH_GET"), {
      has_set_bandwidth: true,
      upstream_bandwidth: 20_480,
      downstream_bandwidth: 40_960,
    });
    const id = idOf(
      await setBandwidth(deps, { enable: true, downMbps: 100, upMbps: 50, confirm: "qos" }),
    );
    await done(id);
    await until(() => writeJobsRepo.get(t.db, id)!.rollbackDeadline !== null);
    await gate.revertChanges(id);
    await done(writeJobsRepo.get(t.db, id)!.rollbackJobId!);
    expect(deco.get("BANDWIDTH_GET")).toMatchObject({
      enable: false,
      upstream_bandwidth: 20_480,
      downstream_bandwidth: 40_960,
    });
  });
});

describe("QoS on with no bandwidth set", () => {
  const odd = (deco: ReturnType<typeof memoryDeco>) =>
    Object.assign(deco.get("BANDWIDTH_GET"), { enable: true });

  it("is refused by the feature and by the gate, before sending", async () => {
    const { deps, deco, gate } = await mk();
    odd(deco);
    const req = { enable: false, downMbps: 100, upMbps: 50, confirm: "qos" };
    expect(await setBandwidth(deps, req)).toMatchObject({ ok: false, reason: "unsupported" });
    const job = await gate.submit({
      area: "qos",
      write: "BANDWIDTH_SET",
      read: "BANDWIDTH_GET",
      body: buildBandwidth(deco.get("BANDWIDTH_GET"), { enable: false, up: 2048, down: 2048 }),
      paths: ["enable"],
      confirm: "qos",
    }).finished;
    expect(job).toMatchObject({ state: "failed", error: expect.stringMatching(/no bandwidth/) });
    expect(deco.sent).toEqual([]);
  });
});

describe("turning QoS off", () => {
  async function off(opts: { lineDown?: boolean } = {}) {
    const m = await mk(opts);
    Object.assign(m.deco.get("BANDWIDTH_GET"), {
      enable: true,
      has_set_bandwidth: true,
      upstream_bandwidth: 20_480,
      downstream_bandwidth: 40_960,
    });
    const id = idOf(await setBandwidth(m.deps, { enable: false, confirm: "qos" }));
    await done(id);
    return { ...m, id };
  }
  const state = (id: number) => writeJobsRepo.get(t.db, id)!.rollbackState;
  const staysOff = async (m: Awaited<ReturnType<typeof off>>) => {
    await until(() => state(m.id) === "revert_failed");
    expect(m.deco.sent).toHaveLength(1);
    expect(m.deco.get("BANDWIDTH_GET").enable).toBe(false);
    expect(policyRepo.stopped(t.db)?.reason).toMatch(/turn QoS back on/);
  };

  it("is never undone by a failed check", async () => {
    await staysOff(await off({ lineDown: true }));
  });

  it("is never undone by no answer", async () => {
    const reset = overrideLimits({ rollbackConfirmMs: 30 });
    try {
      await staysOff(await off());
    } finally {
      reset();
    }
  });

  it("is not undone by a script's cleanup, which presses nothing", async () => {
    const m = await off();
    await until(() => writeJobsRepo.get(t.db, m.id)!.rollbackDeadline !== null);
    await m.gate.revertChanges(m.id);
    await staysOff(m);
  });

  it("is undone by a Revert the user presses", async () => {
    const m = await off();
    await until(() => writeJobsRepo.get(t.db, m.id)!.rollbackDeadline !== null);
    const view = (await (await m.api(`/api/jobs/${m.id}`)).json()) as {
      rollback: { noAutoRevert?: boolean };
    };
    expect(view.rollback.noAutoRevert).toBe(true);
    expect((await m.api(`/api/jobs/${m.id}/revert`, { method: "POST", body: {} })).status).toBe(
      200,
    );
    await done(writeJobsRepo.get(t.db, m.id)!.rollbackJobId!);
    expect(m.deco.get("BANDWIDTH_GET").enable).toBe(true);
  });
});

// QoS was on and only its rates changed, then something switched it off: no undo nobody pressed
// may send the snapshot's enable: true.
describe("a rate change, with QoS switched off since", () => {
  const RATES = {
    enable: true,
    has_set_bandwidth: true,
    upstream_bandwidth: 20_480,
    downstream_bandwidth: 40_960,
  };
  const req = { enable: true, downMbps: 100, upMbps: 50, confirm: "qos" };
  const state = (id: number) => writeJobsRepo.get(t.db, id)!.rollbackState;
  const rateChange = async (deco: ReturnType<typeof memoryDeco>) => {
    Object.assign(deco.get("BANDWIDTH_GET"), RATES);
  };
  const staysOff = async (deco: ReturnType<typeof memoryDeco>, id: number) => {
    await until(() => state(id) === "revert_failed");
    expect(deco.sent).toHaveLength(1);
    expect(deco.get("BANDWIDTH_GET").enable).toBe(false);
    expect(writeJobsRepo.get(t.db, id)!.error).toMatch(/QoS stays off/);
    expect(policyRepo.stopped(t.db)).toBeDefined();
  };

  it("the write did not verify", async () => {
    const { deps, deco } = await mk();
    await rateChange(deco);
    deco.flags.mangle = () => void (deco.get("BANDWIDTH_GET").enable = false);
    const id = idOf(await setBandwidth(deps, req));
    await done(id);
    await staysOff(deco, id);
  });

  it("the write could not be verified", async () => {
    let blind = false;
    const { deps, deco } = await mk({
      wrap: (p) => ({
        read: async (name, o) => {
          if (blind && writeJobsRepo.get(t.db, 1)!.state !== "failed") throw new Error("no answer");
          return p.read(name, o);
        },
        write: async (name, body, o) => {
          await p.write(name, body, o);
          blind = true;
          deco.get("BANDWIDTH_GET").enable = false;
        },
      }),
    });
    await rateChange(deco);
    const id = idOf(await setBandwidth(deps, req));
    await done(id);
    expect(writeJobsRepo.get(t.db, id)!.rollbackReason).toBe("unverified");
    await staysOff(deco, id);
  });

  it("the panel restarted during the watch", async () => {
    const first = await mk();
    await rateChange(first.deco);
    const id = idOf(await setBandwidth(first.deps, req));
    await done(id);
    await until(() => writeJobsRepo.get(t.db, id)!.rollbackDeadline !== null);
    first.gate.dispose();
    first.deco.get("BANDWIDTH_GET").enable = false;
    // due while the panel was down
    writeJobsRepo.update(t.db, id, { rollbackDeadline: Date.now() - 1 }, Date.now());
    const next = await mk({ deco: first.deco });
    await next.gate.resume();
    await next.gate.settled();
    expect(writeJobsRepo.get(t.db, id)!.rollbackReason).toBe("boot");
    await staysOff(first.deco, id);
  });

  it("a pressed Revert of turning it off is not carried over a restart", async () => {
    let stuck = false;
    const first = await mk({
      wrap: (p) => ({
        read: (name, o) => (stuck ? new Promise<never>(() => {}) : p.read(name, o)),
        write: (name, body, o) => p.write(name, body, o),
      }),
    });
    await rateChange(first.deco);
    const id = idOf(await setBandwidth(first.deps, { enable: false, confirm: "qos" }));
    await done(id);
    await until(() => writeJobsRepo.get(t.db, id)!.rollbackDeadline !== null);
    stuck = true;
    await first.gate.revertChanges(id, { pressed: true });
    first.gate.dispose();
    const next = await mk({ deco: first.deco });
    await next.gate.resume();
    await next.gate.settled();
    await staysOff(first.deco, id);
  });
});

// A rate change that did not verify: its undo is queued, the panel dies before sending it.
describe("a verify_failed undo made again after a restart", () => {
  async function stuckUndo() {
    let stuck = false;
    const first = await mk({
      wrap: (p) => ({
        read: async (name, o) => {
          if (stuck) return new Promise<never>(() => {});
          const value = await p.read(name, o);
          // the next read, the undo's snapshot, never answers
          stuck = first.deco.sent.length === 1 && writeJobsRepo.get(t.db, 1)!.state === "failed";
          return value;
        },
        write: (name, body, o) => p.write(name, body, o),
      }),
    });
    Object.assign(first.deco.get("BANDWIDTH_GET"), {
      enable: true,
      has_set_bandwidth: true,
      upstream_bandwidth: 20_480,
      downstream_bandwidth: 40_960,
    });
    // The Deco stores another download rate than the one sent.
    first.deco.flags.mangle = () =>
      void (first.deco.get("BANDWIDTH_GET").downstream_bandwidth = 99_328);
    const req = { enable: true, downMbps: 100, upMbps: 50, confirm: "qos" };
    const id = idOf(await setBandwidth(first.deps, req));
    await until(() => stuck && writeJobsRepo.get(t.db, id)!.rollbackJobId !== null);
    first.gate.dispose();
    return { id, deco: first.deco };
  }
  const restart = async (deco: ReturnType<typeof memoryDeco>) => {
    const next = await mk({ deco });
    await next.gate.resume();
    await next.gate.settled();
  };

  it("sends the old rates back over the value the read-back showed", async () => {
    const { id, deco } = await stuckUndo();
    await restart(deco);
    expect(deco.sent).toHaveLength(2);
    expect(deco.get("BANDWIDTH_GET")).toMatchObject({ downstream_bandwidth: 40_960 });
    expect(writeJobsRepo.get(t.db, id)!.rollbackState).toBe("reverted");
  });

  it("never overwrites a rate set in the Deco app since", async () => {
    const { id, deco } = await stuckUndo();
    deco.get("BANDWIDTH_GET").downstream_bandwidth = 77_824;
    await restart(deco);
    expect(deco.sent).toHaveLength(1);
    expect(deco.get("BANDWIDTH_GET").downstream_bandwidth).toBe(77_824);
    expect(writeJobsRepo.get(t.db, id)!.rollbackState).toBe("revert_failed");
    expect(policyRepo.stopped(t.db)).toBeDefined();
  });
});

// What the panel itself may send: the shapes tried on the M4.
describe("in the panel", () => {
  const post = async (m: Awaited<ReturnType<typeof mk>>, path: string, body: object) => {
    const res = await m.api(path, { method: "POST", body });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await done(jobId);
    return jobId;
  };
  const rates = { enable: true, downMbps: 100, upMbps: 50, confirm: "qos" };
  const change = async () => {
    const m = await mk({ production: true });
    qosSet(m.deco);
    const id = await post(m, "/api/qos/bandwidth", rates);
    await until(() => writeJobsRepo.get(t.db, id)!.rollbackDeadline !== null);
    return { ...m, id };
  };

  it("changes the rates while QoS is on, and Keep keeps them", async () => {
    const m = await change();
    expect((await m.api(`/api/jobs/${m.id}/keep`, { method: "POST", body: {} })).status).toBe(200);
    expect(writeJobsRepo.get(t.db, m.id)!.rollbackState).toBe("kept");
    expect(m.deco.get("BANDWIDTH_GET")).toMatchObject({
      enable: true,
      downstream_bandwidth: 102_400,
      upstream_bandwidth: 51_200,
    });
  });

  it("a Revert sends the old rates with QoS on", async () => {
    const m = await change();
    await m.api(`/api/jobs/${m.id}/revert`, { method: "POST", body: {} });
    await done(writeJobsRepo.get(t.db, m.id)!.rollbackJobId!);
    await m.gate.settled();
    expect(m.deco.sent[1]!.body.params).toMatchObject({
      enable: true,
      downstream_bandwidth: 40_960,
      upstream_bandwidth: 20_480,
    });
  });

  it("not even a pressed Revert turns QoS back on", async () => {
    const m = await change();
    m.deco.get("BANDWIDTH_GET").enable = false;
    await m.api(`/api/jobs/${m.id}/revert`, { method: "POST", body: {} });
    await until(() => policyRepo.stopped(t.db) !== undefined);
    await m.gate.settled();
    const job = writeJobsRepo.get(t.db, m.id)!;
    expect(writeJobsRepo.get(t.db, job.rollbackJobId!)!.error).toMatch(/no longer holds enable/);
    expect(policyRepo.stopped(t.db)!.reason).toMatch(/nothing sent/);
    expect(m.deco.sent).toHaveLength(1);
    expect(m.deco.get("BANDWIDTH_GET").enable).toBe(false);
    expect(policyRepo.stopped(t.db)).toBeDefined();
  });

  it("gives one hour of High Priority and takes it away", async () => {
    const m = await mk({ production: true });
    qosSet(m.deco);
    const path = `/api/clients/${DEVICE}/priority`;
    for (const seconds of [3600, null]) {
      expect(writeJobsRepo.get(t.db, await post(m, path, { seconds }))!.state).toBe("done");
    }
    expect(
      m.deco.sent.map((s) => (s.body.params as { client_list: object[] }).client_list[0]),
    ).toMatchObject([
      { enable_priority: true, remain_time: 3600 },
      { enable_priority: false, remain_time: -1 },
    ]);
  });

  it.each([-1, 600])("an undo of a priority with %s left sends one hour", async (remain) => {
    const m = await mk({ production: true });
    qosSet(m.deco);
    const entry = () =>
      m.deco
        .get("CLIENT_LIST_GET")
        .client_list.find((c: { mac: string }) => c.mac === DEVICE) as Record<string, unknown>;
    Object.assign(entry(), { enable_priority: true, remain_time: remain });
    m.deco.flags.mangle = () => void (entry().client_type = "other");
    const id = await post(m, `/api/clients/${DEVICE}/priority`, { seconds: null });
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({
      state: "restored",
      error: expect.stringMatching(/^High Priority is back on for 1 hour only/),
    });
    expect((m.deco.sent[1]!.body.params as { client_list: object[] }).client_list[0]).toMatchObject(
      {
        enable_priority: true,
        remain_time: 3600,
      },
    );
  });
});

describe("High Priority", () => {
  const entry = (deco: ReturnType<typeof memoryDeco>) =>
    deco.get("CLIENT_LIST_GET").client_list.find((c: { mac: string }) => c.mac === DEVICE);
  const qosOn = (deco: ReturnType<typeof memoryDeco>) =>
    Object.assign(deco.get("BANDWIDTH_GET"), {
      enable: true,
      has_set_bandwidth: true,
      upstream_bandwidth: 20_480,
      downstream_bandwidth: 40_960,
    });

  const at = (deco: ReturnType<typeof memoryDeco>) => entry(deco);

  it("only a client write says the bandwidth is not set for error -3501", async () => {
    const { deps, deco } = await mk();
    deco.flags.rejectWith = -3501;
    const report = idOf(await setReportEnabled(deps, { enable: false }));
    expect((await done(report)).error).not.toMatch(/bandwidth is not set/);
    policyRepo.clear(t.db);
    qosOn(deco);
    const id = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: -1 }));
    expect((await done(id)).error).toMatch(/bandwidth is not set/);
  });

  it.each(["name", "client_type"])("fails when the write changes the %s", async (key) => {
    const { deps, deco } = await mk();
    qosOn(deco);
    deco.flags.mangle = () => void (at(deco)[key] = "bmV3");
    const id = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: -1 }));
    expect((await done(id)).state).not.toBe("done");
  });

  it("restores a priority that had run out as off", async () => {
    const { deps, deco } = await mk();
    qosOn(deco);
    Object.assign(at(deco), { enable_priority: true, remain_time: 0 });
    deco.flags.mangle = () => void (at(deco).client_type = "other");
    const id = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: 3600 }));
    expect(await done(id)).toMatchObject({ state: "restored", error: expect.any(String) });
    const sent = (deco.sent[1]!.body.params as { client_list: object[] }).client_list[0];
    expect(sent).toMatchObject({ enable_priority: false, remain_time: -1 });
  });

  it.each([
    ["off", false, -1],
    ["one hour", true, 3600],
  ])("an undo that gives back %s keeps the normal message", async (_, on, remain) => {
    const { deps, deco } = await mk();
    qosOn(deco);
    Object.assign(at(deco), { enable_priority: on, remain_time: remain });
    deco.flags.mangle = () => void (at(deco).client_type = "other");
    const id = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: on ? null : 3600 }));
    const job = await done(id);
    expect(job.state).toBe("restored");
    expect(job.error).not.toMatch(/High Priority is back/);
  });

  it("Off can be sent once the hour has run out", async () => {
    const { deps, deco } = await mk();
    qosOn(deco);
    Object.assign(at(deco), { enable_priority: true, remain_time: 0 });
    const id = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: null }));
    expect(await done(id)).toMatchObject({ state: "done" });
    expect(at(deco).enable_priority).toBe(false);
  });

  it("needs QoS on, and never turns it on", async () => {
    const { api, deps, deco } = await mk();
    expect(await setPriority(deps, who, { mac: DEVICE, seconds: 3600 })).toMatchObject({
      reason: "qos_off",
    });
    const d = clientDetailViewSchema.parse(await (await api(`/api/clients/${DEVICE}`)).json());
    expect(d.priority).toMatchObject({ qosReady: false });
    expect(deco.sent).toEqual([]);
  });

  it("the gate checks QoS against its own read", async () => {
    const { gate, deco } = await mk();
    const e = entry(deco);
    const job = await gate.submit({
      area: "clients",
      write: "CLIENT_LIST_SET",
      read: "CLIENT_LIST_GET",
      body: {
        operation: "set",
        params: {
          client_list: [
            {
              mac: DEVICE,
              client_type: e.client_type,
              space_id: e.space_id,
              enable_priority: true,
              remain_time: -1,
              user_set_name_type: false,
            },
          ],
        },
      },
      paths: [`client_list.[mac=${DEVICE}].enable_priority`],
      restore: () => ({ operation: "set", params: {} }),
    }).finished;
    expect(job).toMatchObject({ state: "failed", error: expect.stringMatching(/QoS is off/) });
    expect(deco.sent).toEqual([]);
  });

  it("sends the partial entry and turns it off again", async () => {
    const { deps, deco } = await mk();
    qosOn(deco);
    const id = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: 3600 }));
    expect(await done(id)).toMatchObject({ state: "done" });
    const sent = (deco.sent[0]!.body.params as { client_list: object[] }).client_list[0]!;
    expect(Object.keys(sent).toSorted()).toEqual([
      "client_type",
      "enable_priority",
      "mac",
      "remain_time",
      "space_id",
      "user_set_name_type",
    ]);
    expect(entry(deco)).toMatchObject({ enable_priority: true, remain_time: 3600 });
    const off = idOf(await setPriority(deps, who, { mac: DEVICE, seconds: null }));
    expect(await done(off)).toMatchObject({ state: "done" });
    expect(entry(deco).enable_priority).toBe(false);
  });
});

describe("Monthly Report", () => {
  it("shows months newest first with names, and rereads only on refresh", async () => {
    const { api, deco } = await mk();
    const view = reportViewSchema.parse(await (await api("/api/report")).json());
    expect(view.months.map((m) => m.month)).toEqual([12, 11]);
    expect(view.months[0]).toMatchObject({
      totalKb: 3000,
      dailyKb: [500, 1000, 1500],
      topClients: [{ name: "Device-1", kb: 1500 }, { kb: 1000 }, { kb: 500 }],
      newClients: [{ name: "Device-1", date: "2026-12-2" }],
      scans: 0,
    });
    const count = () => deco.reads.filter((n) => n === "MONTHLY_REPORT_GET").length;
    await api("/api/report");
    expect(count()).toBe(1);
    await api("/api/report?refresh=1");
    expect(count()).toBe(2);
  });

  it("turns recording off without ever snapshotting the report", async () => {
    const { deps, deco } = await mk();
    const id = idOf(await setReportEnabled(deps, { enable: false }));
    expect(await done(id)).toMatchObject({ state: "done" });
    expect(deco.sent[0]!.body).toEqual({ operation: "set", params: { enable: false } });
    expect(deco.reads).not.toContain("MONTHLY_REPORT_GET");
    expect(
      t.db
        .select()
        .from(snapshots)
        .all()
        .map((s) => s.name),
    ).toEqual(["MONTHLY_REPORT_MGR_GET"]);
  });
});
