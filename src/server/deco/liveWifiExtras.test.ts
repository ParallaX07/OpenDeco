// scripts/live/wifi-extras.ts against the fake Deco (injected env, temp "live" DB, a session
// pointed at the fake). Nothing here touches a network.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  IOT_TEST_SSID,
  runWifiExtras,
  type ExtrasDeps,
  type Step,
} from "../../../scripts/live/wifi-extras.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, WRITE_APPLIERS, type Applier, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const LIVE = parseEnv({ DECO_MODE: "live" });
const row = (name: string, on: boolean) =>
  `| ${name} (last recorded) | ${on ? "on" : "off"} | test |`;
// The fixture's main network: 2.4 GHz off, 5 GHz on.
const CAPS = [
  row("Main network 2.4 GHz", false),
  row("Main network 5 GHz", true),
  ...["Guest local access", "Guest bandwidth limit", "IoT Network", "ECO Mode"].map((n) =>
    row(n, false),
  ),
].join("\n");

describe("runWifiExtras", () => {
  let fake: FakeDeco | undefined;
  let t: ReturnType<typeof makeTempDb>;
  let dir: string;
  let restoreLimits: () => void;
  let lines: string[];
  const sessions: DecoSession[] = [];

  beforeEach(() => {
    t = makeTempDb();
    dir = mkdtempSync(join(tmpdir(), "deco-wifix-"));
    writeFileSync(join(dir, "router-state.md"), CAPS);
    lines = [];
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 10,
      postWriteLockoutMs: 800,
      lockNeverClosedCutoffMs: 80,
      probeConnectTimeoutMs: 500,
      requestTimeoutMs: 2_000,
      wifiReadbackSettleMs: 20,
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
    const fixtures = loadFixtures();
    const w = fixtures.reads.get(0x4009) as any;
    for (const b of ["band2_4", "band5_1"]) {
      for (const n of ["host", "iot"]) w[b][n].password = b64(`${n}-pass-123`);
    }
    fake = await startFakeDeco({ fixtures });
  }
  async function run(step: Step, over: Partial<ExtrasDeps> = {}) {
    const f = fake!;
    return runWifiExtras({
      env: LIVE,
      db: t.db,
      step,
      confirm: step,
      link: "ethernet",
      outDir: dir,
      stateFile: join(dir, "router-state.md"),
      print: (l) => lines.push(l),
      checkLink: async () => null,
      panelRunning: async () => false,
      hostMacs: () => [],
      makeSession: () => {
        const s = new DecoSession({
          db: t.db,
          config: { host: f.host, email: f.email, password: f.password },
          discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
          ...(over.enabledGuarded && { enabledGuarded: over.enabledGuarded }),
        });
        sessions.push(s);
        return s;
      },
      ...over,
    });
  }
  const jobs = () => writeJobsRepo.listAfter(t.db, 0);
  const guest = () => (fake!.readState(0x4009) as any).band2_4.guest;

  it("is a dry run without --confirm, and never prints a password", async () => {
    await start();
    for (const step of ["limit-on", "iot-on", "access-on"] as const) {
      const r = await run(step, { confirm: undefined });
      expect([step, r.exitCode, r.sent]).toEqual([step, 0, false]);
    }
    expect(jobs()).toEqual([]);
    expect(lines.join("\n")).not.toContain(b64("iot-pass-123"));
    expect(lines.join("\n")).not.toContain(b64("host-pass-123"));
  });

  it("refuses every write when the router state file is missing", async () => {
    await start();
    for (const step of ["limit-writeback", "eco-writeback"] as const) {
      const r = await run(step, { stateFile: join(dir, "no-such-file.md") });
      expect([r.exitCode, r.sent]).toEqual([1, false]);
    }
    expect(lines.join("\n")).toMatch(/router-state\.example\.md/);
    expect(jobs()).toEqual([]);
  });

  it("schedule-disable works without the router state file: it is how Wi-Fi comes back", async () => {
    await start();
    // As an earlier schedule-enable run left it.
    writeFileSync(join(dir, "enable.json"), JSON.stringify({ step: "schedule-enable" }));
    const schedule = () => fake!.readState(0x43c2) as { enable: boolean };
    schedule().enable = true;
    const off = await run("schedule-disable", { stateFile: join(dir, "no-such-file.md") });
    expect(off.exitCode, lines.join("\n")).toBe(0);
    expect(schedule().enable).toBe(false);
  });

  it("refuses a change when the state differs from the recorded one, and a restore of nothing", async () => {
    await start();
    writeFileSync(
      join(dir, "router-state.md"),
      CAPS.replace(row("Guest local access", false), "") + `\n${row("Guest local access", true)}`,
    );
    expect((await run("access-on")).exitCode).toBe(1);
    expect((await run("access-restore")).exitCode).toBe(2);
    expect(jobs()).toEqual([]);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("limit: write-back, on, then a restore that gives back the exact Kbps read", async () => {
    await start();
    const before = structuredClone(guest().bandwidth_limit);
    for (const step of ["limit-writeback", "limit-on", "limit-restore"] as const) {
      const r = await run(step);
      expect([step, r.exitCode], lines.join("\n")).toEqual([step, 0]);
    }
    expect(guest().bandwidth_limit).toEqual(before);
    expect(jobs().map((j) => j.state)).toEqual(["done", "done", "done"]);
    // The change is undone: nothing is left for a second restore.
    expect((await run("limit-restore")).exitCode).toBe(2);
  });

  const wifi = () => structuredClone(fake!.readState(0x4009)) as any;
  const records = () =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");

  it("iot-on broadcasts a test name and a fresh password; iot-restore puts the snapshot back", async () => {
    await start();
    const before = wifi();
    const on = await run("iot-on");
    expect(on.exitCode, lines.join("\n")).toBe(0);
    const live = wifi().band2_4.iot;
    expect([live.enable, live.ssid]).toEqual([true, b64(IOT_TEST_SSID)]);
    expect(live.password).not.toBe(before.band2_4.iot.password);
    expect(Buffer.from(live.password, "base64").toString().length).toBeGreaterThanOrEqual(24);
    expect(wifi().band5_1.iot.enable).toBe(false);
    // A second run would record the test values as the ones to put back.
    expect((await run("iot-on")).exitCode).toBe(1);
    const off = await run("iot-restore");
    expect(off.exitCode, lines.join("\n")).toBe(0);
    for (const b of ["band2_4", "band5_1"]) expect(wifi()[b].iot).toEqual(before[b].iot);
    expect(JSON.stringify([on.body, off.body])).not.toContain('"host"');
    const printed = `${lines.join("\n")}\n${records()}\n${JSON.stringify(jobs())}`;
    for (const secret of [live.password, before.band2_4.iot.password as string]) {
      expect(printed).not.toContain(secret);
      expect(printed).not.toContain(Buffer.from(secret, "base64").toString());
    }
  });

  it("iot-on refuses when the IoT Network it found could not be put back", async () => {
    await start();
    const w = fake!.readState(0x4009) as any;
    for (const b of ["band2_4", "band5_1"]) w[b].iot.ssid = w[b].host.ssid;
    const r = await run("iot-on");
    expect([r.exitCode, r.sent, jobs().length]).toEqual([1, false, 0]);
    expect(lines.join("\n")).toContain("iot-restore could not put");
  });

  it("access-on refuses while the Guest Network is on", async () => {
    await start();
    (fake!.readState(0x4009) as any).band5_1.guest.enable = true;
    const r = await run("access-on");
    expect([r.exitCode, r.sent]).toEqual([1, false]);
    expect(lines.join("\n")).toContain("Guest Network is not off");
  });

  it("refuses every step when a main band differs from the recorded one", async () => {
    await start();
    (fake!.readState(0x4009) as any).band2_4.host.enable = true;
    for (const step of ["limit-writeback", "eco-writeback", "wps-start"] as const) {
      const r = await run(step);
      expect([step, r.exitCode, r.sent]).toEqual([step, 1, false]);
    }
    expect(jobs()).toEqual([]);
  });

  it("stops when a write moves a main band, whatever the setting", async () => {
    await start();
    const real = WRITE_APPLIERS[0x4008]!;
    const appliers = WRITE_APPLIERS as Record<number, Applier>;
    appliers[0x4008] = {
      ...real,
      apply: (cur: any, p) => {
        const next = real.apply(cur, p) as any;
        next.band5_1.host.enable = false;
        return next;
      },
    };
    try {
      const r = await run("limit-writeback");
      expect([r.exitCode, r.sent]).toEqual([1, true]);
      expect(policyRepo.stopped(t.db)).toBeDefined();
    } finally {
      appliers[0x4008] = real;
    }
  });

  it("wps targets the Deco by role, not by list order", async () => {
    await start();
    // The fixture's WPS list names the satellite first.
    const dry = { confirm: undefined };
    const main = await run("wps-start", dry);
    expect(JSON.stringify(main.body)).toContain("0000000001");
    expect(lines.join("\n")).toContain("role master");
    const sat = await run("wps-start", { ...dry, device: "satellite" });
    expect(JSON.stringify(sat.body)).toContain("0000000004");
    expect(lines.join("\n")).toContain("role slave");
  });

  it("wps-start-stop sends the stop in the same run", async () => {
    await start();
    const r = await run("wps-start-stop", { enabledGuarded: new Set([0x4216]) });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(jobs().map((j) => j.state)).toEqual(["done", "done"]);
    expect(JSON.stringify(r.body)).toContain('"idle"');
  });

  it("wps is refused by the gate: nothing is sent and writes are not stopped", async () => {
    await start();
    const r = await run("wps-start");
    expect([r.exitCode, r.sent]).toEqual([1, false]);
    expect(jobs()).toEqual([]);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });
});
