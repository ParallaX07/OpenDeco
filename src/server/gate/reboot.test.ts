// Reboot, Reboot Schedule, Location and LED through the gate: body and grade refusals, and the
// reboot job (never resent, satellite watched, main Deco refused, restart).

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import type { RouterPort } from "../deco/port.ts";
import { SessionUnavailableError } from "../deco/session.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { rebootBody, scheduleBody } from "../features/nodes/nodes.ts";
import { createGate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import {
  SCHEDULE_SHAPE_GRADES,
  classifySchedule,
  nicknameProblem,
  rebootProblem,
  scheduleShape,
} from "./nodeBody.ts";
import { ENABLED_GUARDED } from "../deco/denylist.ts";
import { GateRefusedError } from "./policy.ts";

const AREAS = ["led", "nodes", "reboot", "reboot-schedule"];
const GUARDED = new Set([0x4016, 0x42e1]);
const MAIN = "DEVICE-00000001";
const SATELLITE = "DEVICE-00000002";
const node = (id: string, role: string, status = "connected") => ({
  device_id: id,
  role,
  group_status: status,
  nickname: "office",
});
const list = (satellite = "connected") => ({
  device_list: [node(MAIN, "master"), node(SATELLITE, "slave", satellite)],
});

let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;

beforeEach(() => {
  t = makeTempDb();
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    rebootWatchPollMs: 5,
    rebootSettleMs: 60,
    rebootWatchMaxMs: 400,
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

// A scripted port: the node list answers are taken from `states` in turn (last one repeats).
function scripted(
  opts: {
    states?: ("connected" | "disconnected" | "throw" | "hostkey")[];
    noMain?: boolean;
    write?: () => Promise<unknown>;
    enabledGuarded?: ReadonlySet<number>;
    allowUnverified?: boolean;
    // No live link and a shut port for this many probes, from the send on.
    shutPolls?: number;
  } = {},
) {
  let shut = 0;
  let readsWhileShut = 0;
  const nodeOpts: unknown[] = [];
  const sent: unknown[] = [];
  const states = [...(opts.states ?? ["connected"])];
  let nodeReads = 0;
  const port = {
    read: async (name: string, readOpts?: unknown) => {
      if (name !== "DEVICE_LIST_GET") return {};
      nodeReads++;
      nodeOpts.push(readOpts);
      if (shut > 0) readsWhileShut++;
      const state = (states.length > 1 ? states.shift() : states[0])!;
      if (state === "throw") throw new Error("the Deco is not answering");
      if (state === "hostkey") throw new SessionUnavailableError("host_key_changed", "new key");
      if (opts.noMain) return { device_list: [node(SATELLITE, "slave", state)] };
      return list(state);
    },
    write: async (_name: string, body: unknown) => {
      sent.push(body);
      shut = opts.shutPolls ?? 0;
      return opts.write ? opts.write() : {};
    },
  } as unknown as RouterPort;
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port,
    session: {
      status: () =>
        ({
          readOnly: false,
          firmware: null,
          pinnedFingerprint: null,
          state: shut > 0 ? "disconnected" : "connected",
        }) as never,
      probeReachable: async () => shut === 0 || --shut === 0,
    },
    lockout: createLockout(),
    enabledAreas: AREAS,
    enabledGuarded: opts.enabledGuarded ?? GUARDED,
    allowUnverified: opts.allowUnverified ?? true,
  });
  return { gate, sent, nodeReads: () => nodeReads, readsWhileShut: () => readsWhileShut, nodeOpts };
}

const rebootSpec = (ids: string[], over: Partial<WriteSpec> = {}): WriteSpec => ({
  area: "reboot",
  write: "DEVICE_LIST_REBOOT",
  read: "DEVICE_LIST_GET",
  body: rebootBody(ids),
  paths: [],
  confirm: "reboot",
  ...over,
});
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    if (err instanceof GateRefusedError) return err.reason;
    throw err;
  }
  return "allowed";
};

describe("node bodies", () => {
  it("accepts only the app's shapes", () => {
    expect(nicknameProblem({ device_id: "a", nickname: "office" })).toBeNull();
    for (const bad of [
      { device_id: "a", nickname: "custom", custom_nickname: "WHg=" },
      { device_id: "a", nickname: "garage" },
      { device_id: "a", nickname: "custom" },
      { device_id: "a", nickname: "office", custom_nickname: "WHg=" },
      { device_id: "a", nickname: "office", role: "master" },
      { nickname: "office" },
    ]) {
      expect(nicknameProblem(bad), JSON.stringify(bad)).not.toBeNull();
    }
    expect(rebootProblem({ device_list: [{ device_id: "a" }] })).toBeNull();
    for (const bad of [
      { device_list: [] },
      { device_list: [{ device_id: "" }] },
      { device_list: [{ device_id: "a", role: "master" }] },
      { device_list: [{ device_id: "a" }, { device_id: "a" }] },
      {},
    ]) {
      expect(rebootProblem(bad), JSON.stringify(bad)).not.toBeNull();
    }
  });

  it("builds the schedule body: an unchanged one is the read echoed, a change carries a day", () => {
    const daily = { enable: false, setting: { mode: "every_day", time: 180 } };
    const same = { enabled: false, mode: "every_day" as const, day: 0, time: 180 };
    expect(scheduleBody(daily, same).params).toEqual(daily);
    expect(scheduleBody(daily, { ...same, enabled: true }).params).toEqual({
      enable: true,
      setting: { mode: "every_day", time: 180, day: 0 },
    });
    const weekly = scheduleBody(daily, { enabled: true, mode: "every_week", day: 6, time: 60 });
    expect(weekly.params).toEqual({
      enable: true,
      setting: { mode: "every_week", time: 60, day: 6 },
    });
    expect(classifySchedule(daily)).toEqual({ kind: "ok", shape: "disabled" });
    expect(classifySchedule(weekly.params)).toEqual({ kind: "ok", shape: "weekly" });
    expect(classifySchedule({ enable: true, setting: { mode: "every_week", time: 1 } }).kind).toBe(
      "refused",
    );
  });
});

describe("the schedule write-back shape", () => {
  const read = { enable: false, setting: { mode: "every_day", time: 180 } };
  it("is only an exact echo of the fresh read of a disabled schedule", () => {
    expect(scheduleShape(read, read)).toBe("writeback");
    const other = { enable: false, setting: { mode: "every_day", time: 181 } };
    expect(scheduleShape(other, read)).toBe("disabled");
    const on = { ...read, enable: true };
    expect(scheduleShape(on, on)).toBe("daily");
    expect(SCHEDULE_SHAPE_GRADES).toEqual({
      writeback: "m4-verified",
      disabled: "inferred",
      daily: "inferred",
      weekly: "inferred",
    });
  });
});

describe("gate refusals", () => {
  it("refuses below m4-verified, guarded and wrong-word writes from the panel", () => {
    const panel = scripted({ enabledGuarded: new Set(), allowUnverified: false });
    expect(refusal(() => panel.gate.submit(rebootSpec([SATELLITE])))).toBe("unverified");
    const live = scripted({ enabledGuarded: new Set() });
    expect(refusal(() => live.gate.submit(rebootSpec([SATELLITE])))).toBe("guarded");
    const enabled = scripted();
    expect(
      refusal(() => enabled.gate.submit(rebootSpec([SATELLITE], { confirm: "Reboot now" }))),
    ).toBe("unconfirmed");
    expect(
      refusal(() => enabled.gate.submit(rebootSpec([SATELLITE], { paths: ["device_list"] }))),
    ).toBe("bad_spec");
    expect(refusal(() => enabled.gate.submit(rebootSpec([])))).toBe("bad_spec");
    expect([...panel.sent, ...live.sent, ...enabled.sent]).toEqual([]);
  });

  // The tier is open (amendment 2026-12-22), the grade is not: the panel is still refused.
  it("refuses the enabled but unverified writes from the panel with the real tier", () => {
    const panel = scripted({ enabledGuarded: ENABLED_GUARDED, allowUnverified: false });
    expect(ENABLED_GUARDED.has(0x4016) && ENABLED_GUARDED.has(0x42e1)).toBe(true);
    expect(refusal(() => panel.gate.submit(rebootSpec([SATELLITE])))).toBe("unverified");
    expect(panel.sent).toEqual([]);
  });

  it("refuses to reboot a Deco that is not connected", async () => {
    const { gate, sent } = scripted({ states: ["disconnected"] });
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job).toMatchObject({ state: "failed" });
    expect(sent).toEqual([]);
  });
});

describe("the reboot job", () => {
  it("watches a satellite until it has been away and is back", async () => {
    const { gate, sent } = scripted({
      states: ["connected", "connected", "disconnected", "throw", "connected"],
    });
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job).toMatchObject({ state: "done", error: null, requestsSent: 1 });
    expect(sent).toHaveLength(1);
    expect(gate.writesStopped()).toBeUndefined();
  });

  it("reports a reboot it never saw as unproven, not as a plain done", async () => {
    const { gate, sent } = scripted();
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job.state).toBe("done");
    expect(job.error).toMatch(/^unproven: /);
    expect(sent).toHaveLength(1);
  });

  it("does not take an early return as back: it may drop again before the settle time", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      rebootWatchPollMs: 5,
      rebootSettleMs: 200,
      rebootWatchMaxMs: 500,
    });
    const { gate } = scripted({
      states: ["connected", "disconnected", "connected", "connected", "connected", "disconnected"],
    });
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job.state).toBe("failed");
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("takes no other write while the reboot is watched", async () => {
    // The second job waits out the post-write hold of the first.
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      rebootWatchPollMs: 5,
      rebootSettleMs: 60,
      rebootWatchMaxMs: 400,
      postWriteLockoutMs: 20,
      lockedPortProbeGapMs: 5,
    });
    const { gate } = scripted({ states: ["connected", "disconnected", "connected"] });
    const running = gate.submit(rebootSpec([SATELLITE]));
    const led: WriteSpec = {
      area: "led",
      write: "AUTO_LED_SET",
      read: "AUTO_LED_GET",
      body: { operation: "set", params: { enable: true } },
      paths: ["enable"],
      restore: (s) => ({ operation: "set", params: s as Record<string, unknown> }),
    };
    expect(refusal(() => gate.submit(led))).toBe("busy");
    expect(refusal(() => gate.submit(rebootSpec([SATELLITE])))).toBe("busy");
    await running.finished;
    // Settled: the next one is taken again.
    expect(refusal(() => gate.submit(rebootSpec([SATELLITE])))).toBe("allowed");
    await gate.settled();
  });

  it("does not read while there is no link and the port is shut", async () => {
    const { gate, sent, readsWhileShut } = scripted({
      states: ["connected", "disconnected", "connected"],
      shutPolls: 3,
    });
    await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(sent).toHaveLength(1);
    expect(readsWhileShut()).toBe(0);
  });

  it("reads a live link only as that link, so a drop in between cannot log in", async () => {
    const { gate, nodeOpts } = scripted({ states: ["connected", "disconnected", "connected"] });
    await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(nodeOpts.at(-1)).toEqual({ existingLinkOnly: true });
  });

  it("holds the app's reads for as long as the reboot is watched", async () => {
    const { gate } = scripted({ states: ["connected", "disconnected", "connected"] });
    expect(gate.holdsReads()).toBe(false);
    const running = gate.submit(rebootSpec([SATELLITE]));
    expect(gate.holdsReads()).toBe(true);
    await running.finished;
    expect(gate.holdsReads()).toBe(false);
  });

  it("stops at a changed host key during the watch, without resending", async () => {
    const { gate, sent } = scripted({ states: ["connected", "disconnected", "hostkey"] });
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job.state).toBe("failed");
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
    expect(sent).toHaveLength(1);
  });

  it("stops writes when the Deco does not come back, without resending", async () => {
    const { gate, sent } = scripted({ states: ["connected", "disconnected"] });
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job.state).toBe("failed");
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
    expect(sent).toHaveLength(1);
  });

  it("refuses the main Deco, and a list with no main Deco, before sending", async () => {
    for (const ids of [[MAIN], [MAIN, SATELLITE]]) {
      const { gate, sent } = scripted();
      const job = await gate.submit(rebootSpec(ids)).finished;
      expect(job).toMatchObject({ state: "failed", error: expect.stringContaining("main Deco") });
      expect(sent).toEqual([]);
    }
    const { gate, sent } = scripted({ noMain: true });
    expect((await gate.submit(rebootSpec([SATELLITE])).finished).state).toBe("failed");
    expect(sent).toEqual([]);
  });

  it("never resends an unanswered reboot", async () => {
    const { gate, sent } = scripted({
      write: () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })),
    });
    const job = await gate.submit(rebootSpec([SATELLITE])).finished;
    expect(job.state).toBe("failed");
    expect(sent).toHaveLength(1);
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("a restart in the middle fails the job and stops writes, sending nothing", async () => {
    const first = scripted();
    const done = await first.gate.submit(rebootSpec([SATELLITE])).finished;
    writeJobsRepo.update(t.db, done.id, { state: "router_busy" }, Date.now());
    const next = scripted();
    await next.gate.resume();
    const job = writeJobsRepo.get(t.db, done.id)!;
    expect(job.state).toBe("failed");
    expect(next.gate.writesStopped()).toMatchObject({ jobId: done.id });
    expect(next.sent).toEqual([]);
  });
});
