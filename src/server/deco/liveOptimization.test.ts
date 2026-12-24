// scripts/live/optimization.ts against the fake Deco: injected env, a temp "live" DB and a
// session pointed at the fake.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { runOptimization, type OptimizationDeps } from "../../../scripts/live/optimization.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { overrideLimits } from "../testing/limits.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
const SCAN = 0x424f;
const OPTIMIZE = 0x4250;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let caps: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

const capabilities = (low = "off", high = "on") =>
  `| Fact | Value | Source |\n|---|---|---|\n| Main network 2.4 GHz (last recorded) | ${low} | x |\n| Main network 5 GHz (last recorded) | ${high} | x |\n`;

beforeEach(async () => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-optimization-"));
  caps = join(out, "router-state.md");
  writeFileSync(caps, capabilities());
  lines = [];
  restoreLimits = overrideLimits({
    optimizationScanHoldMs: 10,
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 100,
    lockNeverClosedCutoffMs: 30,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    optimizationScanTimeoutMs: 2_000,
    optimizationWatchPollMs: 20,
    optimizationSettleMs: 30,
    optimizationPingWindowMs: 30,
    watchPingGapMs: 5,
    optimizationWatchMaxMs: 2_000,
    wifiReadbackSettleMs: 5,
  });
  fake = await startFakeDeco({ fixtures: loadFixtures() });
  fake.set({ scanOptimizeTime: 0 });
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  await fake.stop();
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

const run = (over: Partial<OptimizationDeps> = {}) =>
  runOptimization({
    env: LIVE,
    panelRunning: async () => false,
    ping: async () => "reply",
    db: t.db,
    step: "optimize",
    confirm: "optimize",
    link: "ethernet",
    checkLink: () => null,
    outDir: join(out, "optimization-verify"),
    stateFile: caps,
    print: (line) => lines.push(line),
    makeSession: (extra) => {
      const session = new DecoSession({
        db: t.db,
        ...extra,
        config: { host: fake.host, email: fake.email, password: fake.password },
        discover: (h) => discover(h, { port: fake.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      return session;
    },
    ...over,
  });
const sent = (opcode: number) => fake.stats.requests[opcode] ?? 0;

describe("live:optimization", () => {
  it("sends neither the scan nor Optimize in a dry run", async () => {
    for (const step of ["scan", "optimize"]) {
      const r = await run({ step, confirm: undefined, link: undefined });
      expect(r.exitCode, lines.join("\n")).toBe(0);
    }
    expect(sent(SCAN) + sent(OPTIMIZE)).toBe(0);
    // What really goes on the wire for both.
    expect(lines.join("\n")).toContain('body {"config_version": ');
    expect(lines.join("\n")).not.toContain("no body");
  });

  it("refuses a wrong --confirm, no --link and a band the user changed", async () => {
    expect((await run({ confirm: "scan" })).exitCode).toBe(2);
    expect((await run({ link: undefined })).exitCode).toBe(2);
    writeFileSync(caps, capabilities("on", "on"));
    expect((await run()).exitCode).toBe(1);
    expect(sent(SCAN) + sent(OPTIMIZE)).toBe(0);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("refuses when the router state file is missing", async () => {
    expect((await run({ stateFile: join(out, "no-such-file.md") })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/router-state\.example\.md/);
    expect(sent(SCAN) + sent(OPTIMIZE)).toBe(0);
  });

  it("scans and prints the reply and its timing", async () => {
    fake.set({ scanDelayMs: 50 });
    const r = await run({ step: "scan", confirm: "scan" });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(lines.join("\n")).toContain('"need_optimize":true');
    expect(lines.join("\n")).toContain("the scan took");
    expect([sent(SCAN), sent(OPTIMIZE)]).toEqual([1, 0]);
  });

  // The user turns a band on while the scan runs.
  const movedAfterScan = (line: string) => {
    lines.push(line);
    if (line.startsWith("scan reply")) writeFileSync(caps, capabilities("on", "on"));
  };

  it.each(["scan", "optimize"])(
    "stops writes when a band moved after the %s scan",
    async (step) => {
      expect((await run({ step, confirm: step, print: movedAfterScan })).exitCode).toBe(1);
      expect([sent(SCAN), sent(OPTIMIZE)]).toEqual([1, 0]);
      expect(policyRepo.stopped(t.db)?.reason).toContain("data/router-state.md");
    },
  );

  it("stops writes when a sent scan never answers", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 10,
      optimizationScanTimeoutMs: 200,
      optimizationScanHoldMs: 10,
    });
    fake.set({ scanDelayMs: 600 });
    expect((await run({ step: "scan", confirm: "scan" })).exitCode).toBe(1);
    expect(sent(SCAN)).toBe(1);
    expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: 0 });
  });

  it("gives Optimize's answer the scan's timeout, not the default one", async () => {
    const slow = overrideLimits({ requestTimeoutMs: 300, optimizationScanTimeoutMs: 2_000 });
    fake.set({ optimizeAckDelayMs: 600 });
    const r = await run();
    slow();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(sent(OPTIMIZE)).toBe(1);
  });

  it("says not to promote when the channels stayed", async () => {
    fake.set({ optimizeKeepsChannels: true });
    const r = await run();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(lines.join("\n")).toContain("The Deco kept the same channels: do not promote");
  });

  it("does not send Optimize when the scan finds nothing", async () => {
    fake.set({ scanNeedsOptimize: false });
    expect((await run()).exitCode).toBe(0);
    expect([sent(SCAN), sent(OPTIMIZE)]).toEqual([1, 0]);
  });

  it("scans, optimizes once through a dropped port and shows the new channels", async () => {
    fake.set({ lockoutMs: 80 });
    const r = await run();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect([sent(SCAN), sent(OPTIMIZE)]).toEqual([1, 1]);
    expect(lines.join("\n")).toContain("channel 149");
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("stops writes when the satellite stays offline", async () => {
    fake.set({ optimizeNodeStaysDown: true });
    expect((await run()).exitCode).toBe(1);
    expect(sent(OPTIMIZE)).toBe(1);
    expect(policyRepo.stopped(t.db)?.reason).toContain("have not come back");
  });

  it("stops writes when a Deco cannot be pinged: the run is unproven", async () => {
    expect((await run({ ping: async () => "unavailable" })).exitCode).toBe(1);
    expect(sent(OPTIMIZE)).toBe(1);
    expect(policyRepo.stopped(t.db)?.reason).toContain("unproven");
  });

  it("stops writes when a band switch moved", async () => {
    fake.set({ optimizeMovesBand: true });
    expect((await run()).exitCode).toBe(1);
    expect(sent(OPTIMIZE)).toBe(1);
    expect(policyRepo.stopped(t.db)?.reason).toContain("on/off changed");
  });
});
