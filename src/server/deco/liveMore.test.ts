// scripts/live/more-verify.ts against the fake Deco (injected env, temp "live" DB, a session
// pointed at the fake). Nothing here touches a network.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  countdownVerdict,
  macHash,
  runMore,
  type MoreDeps,
  type Step,
} from "../../../scripts/live/more-verify.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
const CAPS = "| Monthly Report (last recorded) | on | t |\n| QoS (last recorded) | off | t |\n";
const DEVICE = "MAC-00000013";
const probe = { ping: async () => "reply" as const, resolve: async () => true };

describe("runMore", () => {
  let fake: FakeDeco | undefined;
  let t: ReturnType<typeof makeTempDb>;
  let dir: string;
  let restoreLimits: () => void;
  let lines: string[];
  const sessions: DecoSession[] = [];

  beforeEach(() => {
    t = makeTempDb();
    dir = mkdtempSync(join(tmpdir(), "deco-more-"));
    writeFileSync(join(dir, "router-state.md"), CAPS);
    lines = [];
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 10,
      postWriteLockoutMs: 800,
      lockNeverClosedCutoffMs: 80,
      probeConnectTimeoutMs: 500,
      requestTimeoutMs: 2_000,
      liveKeepPollMs: 10,
      livePriorityRecheckMs: 5,
      rollbackCheckSettleMs: 50,
      rollbackCheckRetryMs: 10,
    });
  });
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close();
    await fake?.stop();
    fake = undefined;
    restoreLimits();
    t.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  async function start() {
    fake = await startFakeDeco({ fixtures: loadFixtures() });
  }

  function run(step: Step, extra: Partial<MoreDeps> = {}) {
    const f = fake!;
    return runMore({
      env: LIVE,
      db: t.db,
      step,
      confirm: step,
      link: "ethernet",
      outDir: dir,
      stateFile: join(dir, "router-state.md"),
      print: (l) => lines.push(l),
      panelRunning: async () => false,
      checkLink: async () => null,
      hostMacs: () => [],
      probe,
      ask: async () => "keep",
      makeSession: () => {
        const s = new DecoSession({
          db: t.db,
          config: { host: f.host, email: f.email, password: f.password },
          discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
        });
        sessions.push(s);
        return s;
      },
      ...extra,
    });
  }
  const jobs = () => writeJobsRepo.listAfter(t.db, 0);
  const records = () =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");

  it("a dry run sends nothing, and a restore needs this script's own change", async () => {
    await start();
    const dry = await run("report-off", { confirm: undefined });
    expect([dry.exitCode, dry.sent, jobs().length]).toEqual([0, false, 0]);
    for (const step of ["report-on", "qos-off"] as const) {
      expect((await run(step)).exitCode).toBe(2);
    }
  });

  it("refuses when the router state file is missing", async () => {
    await start();
    const r = await run("report-off", { stateFile: join(dir, "no-such-file.md") });
    expect([r.exitCode, r.sent]).toEqual([1, false]);
    expect(lines.join("\n")).toMatch(/router-state\.example\.md/);
  });

  it("report: off then on, printing month names and no client data", async () => {
    await start();
    expect((await run("report-off")).exitCode, lines.join("\n")).toBe(0);
    expect((fake!.readState(0x4222) as { enable: boolean }).enable).toBe(false);
    expect((await run("report-on")).exitCode, lines.join("\n")).toBe(0);
    expect((fake!.readState(0x4222) as { enable: boolean }).enable).toBe(true);
    const printed = `${lines.join("\n")}\n${records()}`;
    expect(printed).toContain("2026-11");
    expect(printed).toMatch(/2026-12: total flow 3000 .*days 3.*clients 3, new clients 1/);
    expect(printed).not.toContain("Device-1");
    expect(printed).not.toContain("MAC-0000000");
  });

  it("refuses when the setting differs from the recorded one", async () => {
    await start();
    (fake!.readState(0x4222) as { enable: boolean }).enable = false;
    const r = await run("report-writeback");
    expect([r.exitCode, r.sent, jobs().length]).toEqual([1, false, 0]);
  });

  it("qos-set, qos-on, priority on and off, qos-off", async () => {
    await start();
    const set = await run("qos-set", { down: "100", up: "50" });
    expect(set.exitCode, lines.join("\n")).toBe(0);
    expect(fake!.readState(0x4219)).toMatchObject({
      enable: false,
      downstream_bandwidth: 102_400,
      upstream_bandwidth: 51_200,
    });
    expect(jobs()[0]!.rollbackState).toBe("kept");
    expect((await run("qos-on")).exitCode, lines.join("\n")).toBe(0);
    const hash = macHash(DEVICE);
    const on = await run("priority-on", { macHash: hash });
    expect(on.exitCode, lines.join("\n")).toBe(0);
    expect((await run("priority-off", { macHash: hash })).exitCode, lines.join("\n")).toBe(0);
    // An undo compares no recorded row, so it works without the router state file.
    const off = await run("qos-off", { stateFile: join(dir, "no-such-file.md") });
    expect(off.exitCode, lines.join("\n")).toBe(0);
    expect((fake!.readState(0x4219) as { enable: boolean }).enable).toBe(false);
    expect(`${lines.join("\n")}\n${records()}`).not.toContain(DEVICE);
  }, 20_000); // five script runs in a row

  it("a revert at the prompt leaves nothing for the restore step to undo", async () => {
    await start();
    await run("qos-set", { down: "100", up: "50" });
    const r = await run("qos-on", { ask: async () => "revert" });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect((fake!.readState(0x4219) as { enable: boolean }).enable).toBe(false);
    expect((await run("qos-off")).exitCode).toBe(2);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("qos-writeback sends the Deco's own QoS back unchanged, and only that", async () => {
    await start();
    writeFileSync(join(dir, "router-state.md"), CAPS.replace("| off |", "| on |"));
    const own = { enable: true, upstream_bandwidth: 153_600, downstream_bandwidth: 153_600 };
    Object.assign(fake!.readState(0x4219) as object, own, { has_set_bandwidth: true });
    const other = await run("qos-writeback", { down: "150", up: "100" });
    expect([other.exitCode, other.sent, jobs().length]).toEqual([1, false, 0]);
    // Keep and revert both leave it on at the same rates.
    for (const answer of ["keep", "revert"]) {
      const r = await run("qos-writeback", { down: "150", up: "150", ask: async () => answer });
      expect(r.exitCode, lines.join("\n")).toBe(0);
      expect(r.body!.params).toMatchObject(own);
      expect(fake!.readState(0x4219)).toMatchObject(own);
    }
    // Priority then needs no qos-set or qos-on, and the QoS setting stays as it was.
    const hash = macHash(DEVICE);
    expect((await run("priority-on", { macHash: hash })).exitCode, lines.join("\n")).toBe(0);
    expect((await run("priority-off", { macHash: hash })).exitCode, lines.join("\n")).toBe(0);
    expect(fake!.readState(0x4219)).toMatchObject(own);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  }, 20_000);

  it("the check still has its link when the session would go idle before a full lock ends", async () => {
    await start();
    writeFileSync(join(dir, "router-state.md"), CAPS.replace("| off |", "| on |"));
    const own = { enable: true, upstream_bandwidth: 153_600, downstream_bandwidth: 153_600 };
    Object.assign(fake!.readState(0x4219) as object, own, { has_set_bandwidth: true });
    // As on the real Deco: idle release (2 min) before the full lockout, port never closed.
    const undo = overrideLimits({
      sessionIdleReleaseMs: 500,
      postWriteLockoutMs: 1_500,
      rollbackConfirmMs: 2_000,
    });
    const r = await run("qos-writeback", { down: "150", up: "150" });
    undo();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(jobs()[0]!.rollbackState).toBe("kept");
  });

  it("qos-rates only follows a kept write-back, and a revert puts the old rates back", async () => {
    await start();
    writeFileSync(join(dir, "router-state.md"), CAPS.replace("| off |", "| on |"));
    const own = { enable: true, upstream_bandwidth: 153_600, downstream_bandwidth: 153_600 };
    Object.assign(fake!.readState(0x4219) as object, own, { has_set_bandwidth: true });
    const next = { down: "800", up: "250" };
    const early = await run("qos-rates", next);
    expect([early.exitCode, early.sent]).toEqual([1, false]);
    await run("qos-writeback", { down: "150", up: "150" });
    const back = await run("qos-rates", { ...next, ask: async () => "revert" });
    expect(back.exitCode, lines.join("\n")).toBe(0);
    expect(fake!.readState(0x4219)).toMatchObject(own);
    const kept = await run("qos-rates", next);
    expect(kept.exitCode, lines.join("\n")).toBe(0);
    expect(fake!.readState(0x4219)).toMatchObject({
      enable: true,
      downstream_bandwidth: 819_200,
      upstream_bandwidth: 256_000,
    });
    // The Deco now holds other rates than the write-back confirmed.
    expect((await run("qos-rates", next)).sent).toBe(false);
  }, 20_000);

  it.each(["no answer", "changed later"])("qos-writeback stops writes on: %s", async (how) => {
    await start();
    writeFileSync(join(dir, "router-state.md"), CAPS.replace("| off |", "| on |"));
    const state = fake!.readState(0x4219) as Record<string, unknown>;
    const own = { enable: true, upstream_bandwidth: 153_600, downstream_bandwidth: 153_600 };
    Object.assign(state, own, { has_set_bandwidth: true });
    const undo = overrideLimits({ rollbackConfirmMs: 300 });
    const ask = async () => {
      if (how === "no answer") return "";
      (fake!.readState(0x4219) as { enable: boolean }).enable = false;
      return "keep";
    };
    const r = await run("qos-writeback", { down: "150", up: "150", ask });
    undo();
    expect([r.exitCode, r.sent], lines.join("\n")).toEqual([1, true]);
    expect(policyRepo.stopped(t.db)).toBeDefined();
  });

  // qos-set, qos-on and a priority on the test device, ready for priority-off.
  async function prioritised() {
    await start();
    await run("qos-set", { down: "100", up: "50" });
    await run("qos-on");
    const on = await run("priority-on", { macHash: macHash(DEVICE) });
    expect(on.exitCode, lines.join("\n")).toBe(0);
  }
  const device = () =>
    (fake!.readState(0x4012) as { client_list: Record<string, unknown>[] }).client_list.find(
      (c) => c.mac === DEVICE,
    )!;

  it("priority-on reads the time twice and says to turn it off", async () => {
    await prioritised();
    const out = lines.join("\n");
    expect(out).toMatch(/remain_time 3600, then 3600 after \d+ s: it does NOT count down/);
    expect(out).toContain("now run priority-off");
    expect(records()).toContain('"remain": 3600');
  });

  it("judges a countdown in seconds", () => {
    expect(countdownVerdict(3600, 3510, 90)).toBe("it counts down in seconds");
    expect(countdownVerdict(3600, 3598, 90)).toContain("NOT");
  });

  it("priority-off refuses an old record", async () => {
    await prioritised();
    const late = () => Date.now() + 2 * 3_600_000;
    const r = await run("priority-off", { macHash: macHash(DEVICE), now: late });
    expect([r.exitCode, r.sent]).toEqual([2, false]);
  });

  it.each([-1, 7200])("priority-off refuses a time the user set since (%i)", async (left) => {
    await prioritised();
    device().remain_time = left;
    const r = await run("priority-off", { macHash: macHash(DEVICE) });
    expect([r.exitCode, r.sent]).toEqual([1, false]);
  });

  it("priority-on refuses a renamed device", async () => {
    await start();
    await run("qos-set", { down: "100", up: "50" });
    await run("qos-on");
    device().user_set_name_type = true;
    const r = await run("priority-on", { macHash: macHash(DEVICE) });
    expect([r.exitCode, r.sent]).toEqual([1, false]);
    expect(lines.join("\n")).toContain("never renamed");
  });

  it("refuses the QoS steps once the user has changed the rates", async () => {
    await start();
    await run("qos-set", { down: "100", up: "50" });
    (fake!.readState(0x4219) as { upstream_bandwidth: number }).upstream_bandwidth = 2048;
    for (const [step, extra] of [
      ["qos-set", { down: "100", up: "50" }],
      ["qos-on", {}],
    ] as const) {
      const r = await run(step, extra);
      expect([step, r.exitCode, r.sent]).toEqual([step, 1, false]);
    }
  });

  it("only a done or sent record can be undone", async () => {
    await start();
    writeFileSync(
      join(dir, "2026-01-01-report-off.json"),
      JSON.stringify({ step: "report-off", job: { state: "failed" } }),
    );
    expect((await run("report-on")).exitCode).toBe(2);
  });

  it("priority-on refuses while QoS is off", async () => {
    await start();
    const r = await run("priority-on", { macHash: macHash(DEVICE) });
    expect([r.exitCode, r.sent, jobs().length]).toEqual([1, false, 0]);
  });
});
