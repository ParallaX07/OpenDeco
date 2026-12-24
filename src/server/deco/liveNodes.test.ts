// scripts/live/nodes.ts against the fake Deco: injected env, a temp "live" DB and a session
// pointed at the fake. Every run sends at most one write.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  recordedLocation,
  recordedSchedule,
  runNodes,
  type NodesDeps,
} from "../../../scripts/live/nodes.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { overrideLimits } from "../testing/limits.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
const GUARDED = new Set([0x4016, 0x42e1]);
const SATELLITE = "DEC0DE0000000000000000000000000000000004";

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let caps: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];
const extras: (boolean | undefined)[] = [];

const capabilities = (location = "living_room", schedule = "off, every_day, 03:00") =>
  `| Fact | Value | Source |\n|---|---|---|\n| Satellite location (last recorded) | ${location} | x |\n| Reboot Schedule state (last recorded) | ${schedule} | x |\n`;

beforeEach(async () => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-nodes-"));
  caps = join(out, "router-state.md");
  writeFileSync(caps, capabilities());
  lines = [];
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 100,
    lockNeverClosedCutoffMs: 30,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    rebootWatchPollMs: 10,
    rebootSettleMs: 30,
    rebootWatchMaxMs: 2_000,
  });
  fake = await startFakeDeco({ fixtures: loadFixtures() });
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  await fake.stop();
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

const run = (over: Partial<NodesDeps> = {}) =>
  runNodes({
    env: LIVE,
    panelRunning: async () => false,
    ping: async () => "reply",
    db: t.db,
    step: "location-writeback",
    yes: true,
    outDir: join(out, "nodes-verify"),
    stateFile: caps,
    print: (line) => lines.push(line),
    makeSession: (extra) => {
      extras.push(extra.singleLogin);
      const session = new DecoSession({
        db: t.db,
        ...extra,
        config: { host: fake.host, email: fake.email, password: fake.password },
        discover: (h) => discover(h, { port: fake.tdpPort, timeoutMs: 1_000 }),
        enabledGuarded: over.enabledGuarded,
      });
      sessions.push(session);
      return session;
    },
    ...over,
  });
const nickname = (nick: string) => ({ device_id: SATELLITE, nickname: nick });

describe("live:nodes", () => {
  it("reads the recorded rows of the router state file", () => {
    expect(recordedLocation(capabilities("office"))).toBe("office");
    expect(recordedSchedule(capabilities())).toBe("off, every_day, 03:00");
  });

  it("refuses a change when the router state file is missing", async () => {
    const stateFile = join(out, "no-such-file.md");
    expect(
      (
        await run({
          step: "schedule-writeback",
          confirm: "reboot",
          enabledGuarded: GUARDED,
          stateFile,
        })
      ).exitCode,
    ).toBe(1);
    expect(fake.stats.writes).toBe(0);
    expect((await run()).exitCode).toBe(0); // location-writeback, which a change needs first
    expect((await run({ step: "location-change", stateFile })).exitCode).toBe(1);
    expect(fake.stats.writes).toBe(1);
    expect(lines.join("\n")).toMatch(/router-state\.example\.md/);
  });

  it("is a dry run without --yes", async () => {
    const r = await run({ step: "location-change", yes: false });
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toEqual([{ operation: "set", params: nickname("office") }]);
    expect(fake.stats.writes).toBe(0);
    expect(extras.at(-1)).toBe(true);
  });

  it("writes the location back, changes it and restores it, one write each", async () => {
    for (const [step, sent] of [
      ["location-writeback", "living_room"],
      ["location-change", "office"],
      ["location-restore", "living_room"],
    ] as const) {
      const r = await run({ step });
      expect(r.exitCode, lines.join("\n")).toBe(0);
      expect(r.bodies).toEqual([{ operation: "set", params: nickname(sent) }]);
    }
    expect(fake.stats.writes).toBe(3);
  });

  it("refuses a change when the Deco differs from the recorded state", async () => {
    writeFileSync(caps, capabilities("kitchen", "on, every_day, 04:00"));
    expect((await run({ step: "location-change" })).exitCode).toBe(1);
    const schedule = { step: "schedule-writeback", confirm: "reboot", enabledGuarded: GUARDED };
    expect((await run(schedule)).exitCode).toBe(1);
    expect(fake.stats.writes).toBe(0);
    expect(policyRepo.stopped(t.db)).toBeFalsy();
  });

  it("refuses the guarded steps without the word or while the tier is not enabled", async () => {
    for (const step of ["schedule-writeback", "reboot-satellite"]) {
      expect((await run({ step, enabledGuarded: GUARDED })).exitCode).toBe(2);
      const off = { step, confirm: "reboot", enabledGuarded: new Set<number>() };
      expect((await run(off)).exitCode).toBe(2);
    }
    expect(fake.stats.logins).toBe(0);
  });

  it("writes the disabled schedule back as read", async () => {
    const r = await run({ step: "schedule-writeback", confirm: "reboot", enabledGuarded: GUARDED });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(r.bodies).toEqual([
      { operation: "set", params: { enable: false, setting: { mode: "every_day", time: 180 } } },
    ]);
  });

  // The fake never takes a Deco offline, so this reboot is one that was not seen to happen.
  it("reboots only the satellite, once, and fails a reboot it never saw", async () => {
    const r = await run({ step: "reboot-satellite", confirm: "reboot", enabledGuarded: GUARDED });
    expect(r.exitCode, lines.join("\n")).toBe(1);
    expect(r.bodies).toEqual([
      { operation: "reboot", params: { device_list: [{ device_id: SATELLITE }] } },
    ]);
    expect(fake.stats.writes).toBe(1);
    expect(lines.join("\n")).toMatch(/do not promote DEVICE_LIST_REBOOT/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  it("stops writes when a send does not finish cleanly, and then refuses to run", async () => {
    fake.set({ writesStick: false });
    const r = await run({ step: "location-change" });
    expect(r.exitCode).toBe(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect((await run({ step: "location-change" })).exitCode).toBe(2);
    expect(fake.stats.writes).toBeLessThanOrEqual(2);
  });
});
