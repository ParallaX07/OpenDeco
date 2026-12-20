// scripts/live/canary-led.ts end to end against the fake Deco. The script only
// runs live; here runCanary gets an injected env, a temp "live" DB and a session
// pointed at the fake, so no router is involved.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { RUNBOOK, runCanary } from "../../../scripts/live/canary-led.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";

import { auditRepo } from "../repos/auditRepo.ts";
import { loginLockRepo } from "../repos/loginLockRepo.ts";
import { policyRepo } from "../gate/policy.ts";
import { IN_FLIGHT, writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const OP_LED_GET = 0x401a;
const LIVE = parseEnv({ DECO_MODE: "live" });
const ORIGINAL = loadFixtures().reads.get(OP_LED_GET) as Record<string, unknown>;

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
let sessions: DecoSession[];
let built: number;

beforeEach(() => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-canary-"));
  lines = [];
  sessions = [];
  built = 0;
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 800,
    lockNeverClosedCutoffMs: 80,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
  });
});
afterEach(async () => {
  for (const s of sessions) await s.close();
  await fake?.stop();
  fake = undefined;
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

async function start(over: { led?: unknown; behavior?: Partial<FakeDeco["behavior"]> } = {}) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  if (over.led !== undefined) reads.set(OP_LED_GET, over.led);
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp }, behavior: over.behavior });
}

const run = (
  over: { yes?: boolean; ask?: () => Promise<string>; env?: typeof LIVE; link?: string } = {},
) =>
  runCanary({
    env: over.env ?? LIVE,
    panelRunning: async () => false,
    db: t.db,
    yes: over.yes ?? true,
    link: "link" in over ? over.link : "ethernet",
    ask: over.ask,
    outDir: out,
    print: (line) => lines.push(line),
    makeSession: () => {
      built++;
      const f = fake!;
      const session = new DecoSession({
        db: t.db,
        config: { host: f.host, email: f.email, password: f.password },
        discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      return session;
    },
  });

describe("live:canary-led (against the fake Deco)", () => {
  it("flips night mode, measures a closed and reopened port, restores, and reports", async () => {
    await start({ behavior: { lockoutMs: 300, lockoutCloseAfterMs: 40 } });
    const result = await run();

    expect(result.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    // The fake holds the original again.
    const [flip, restore] = result.summary!.phases;
    expect(flip).toMatchObject({ job: "flip", state: "done", neverClosed: false });
    expect(restore).toMatchObject({ job: "restore", state: "done", neverClosed: false });
    for (const p of [flip!, restore!]) {
      expect(p.readAfterAckMs).not.toBeNull();
      expect(p.closedAfterMs).not.toBeNull();
      expect(p.reopenedAfterMs!).toBeGreaterThan(p.closedAfterMs!);
      // connect-only probes, never faster than the gap
      for (let i = 1; i < p.probes.length; i++) {
        expect(p.probes[i]!.atMs - p.probes[i - 1]!.atMs).toBeGreaterThanOrEqual(8);
      }
    }
    // Two jobs audited, with the night-mode flip visible and no raw secrets.
    const audit = auditRepo.list(t.db, { limit: 10 });
    expect(audit.filter((r) => r.result === "done")).toHaveLength(2);
    expect(JSON.stringify(audit)).toContain("enable_night_mode");
    // Timings file and the markdown snippet.
    expect(JSON.parse(readFileSync(result.file!, "utf8")).phases).toHaveLength(2);
    expect(lines.join("\n")).toMatch(/Paste into docs\/capabilities\.md/);
    expect(lines.join("\n")).toMatch(/AUTO_LED_SET flip: read after ACK/);
    // One initial login, no password probes; the link is released at the end.
    expect(fake!.stats.authFailures).toBe(0);
    await expect.poll(() => fake!.openConnections()).toBe(0);
    expect(lines.at(-1)).toBe("session released");
  });

  it("a port that never closed is held for the whole window and recorded as provisional", async () => {
    await start();
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.summary!.phases.map((p) => p.neverClosed)).toEqual([true, true]);
    // not the 80 ms cutoff: the full 800 ms window
    for (const p of result.summary!.phases) expect(p.heldMs!).toBeGreaterThanOrEqual(700);
    expect(lines.join("\n")).toMatch(/never closed within [\d.]+ s \(provisional\)/);
    expect(fake!.stats.writes).toBe(2);
  });

  it("requires --link and labels the timings with it", async () => {
    await start();
    expect((await run({ link: undefined })).exitCode).toBe(2);
    expect((await run({ link: "powerline" })).exitCode).toBe(2);
    expect(built).toBe(0);
    const result = await run({ link: "wifi" });
    expect(result.summary!.link).toBe("wifi");
    expect(JSON.parse(readFileSync(result.file!, "utf8")).link).toBe("wifi");
    expect(lines.join("\n")).toMatch(/- \[wifi\] AUTO_LED_SET flip/);
    expect(lines.join("\n")).toMatch(/stable link/);
    expect(lines.join("\n")).not.toMatch(/must be on Ethernet/);
  });

  it("a gate refusal at submit stops cleanly: summary written, runbook printed", async () => {
    await start();
    const result = await run({
      yes: false,
      // writes get stopped after the start checks and before the flip is queued
      ask: async () => {
        policyRepo.stop(t.db, { reason: "raced", jobId: 1, at: 1 });
        return "yes";
      },
    });
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/the gate refused the flip job/);
    expect(lines).toContain(RUNBOOK);
    expect(existsSync(result.file!)).toBe(true);
  });

  it("the flip body is the read echoed with only night mode changed; the restore is the original", async () => {
    await start();
    await run();
    const rows = writeJobsRepo.listByStates(t.db, ["done"]);
    expect(rows.map((r) => JSON.parse(r.requestJson))).toEqual([
      { operation: "set", params: { ...ORIGINAL, enable_night_mode: true } },
      { operation: "set", params: ORIGINAL },
    ]);
    expect(rows.every((r) => r.mode === "live")).toBe(true);
  });

  it.each([
    ["an extra key", { ...ORIGINAL, schedule: [] }],
    ["a missing key", { enable: true, enable_night_mode: false, time_begin: 1 }],
    ["string times", { ...ORIGINAL, time_begin: "1320" }],
    ["a non-boolean flag", { ...ORIGINAL, enable: 1 }],
  ])("aborts before sending on %s", async (_name, led) => {
    await start({ led });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/exactly enable/);
    await expect.poll(() => fake!.openConnections()).toBe(0);
  });

  it("aborts when night mode is already on, without inverting", async () => {
    await start({ led: { ...ORIGINAL, enable_night_mode: true } });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/already on/);
  });

  it("refuses to start when the login lock is set, and never connects", async () => {
    await start();
    loginLockRepo.set(t.db, "test", Date.now());
    const result = await run();
    expect(result.exitCode).toBe(2);
    expect(built).toBe(0);
    expect(fake!.stats.connections).toBe(0);
  });

  it("refuses to start when writes are stopped or a job is in flight", async () => {
    await start();
    policyRepo.stop(t.db, { reason: "x", jobId: 1, at: 1 });
    expect((await run()).exitCode).toBe(2);
    policyRepo.clear(t.db);
    writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: 0x401b,
      requestJson: "{}",
      createdAt: 1,
      updatedAt: 1,
    });
    expect(IN_FLIGHT).toContain("queued");
    expect((await run()).exitCode).toBe(2);
    expect(built).toBe(0);
  });

  it("needs DECO_MODE=live and a typed yes (unless --yes)", async () => {
    await start();
    expect((await run({ env: parseEnv({ DECO_MODE: "fake" }) })).exitCode).toBe(2);
    expect((await run({ yes: false, ask: async () => "no" })).exitCode).toBe(2);
    expect(built).toBe(0);
    expect((await run({ yes: false, ask: async () => " yes " })).exitCode).toBe(0);
  });

  it("stops at once and prints the runbook when the gate fails", async () => {
    await start({ behavior: { writesStick: false } });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(1); // no restore job after a failure
    expect(lines).toContain(RUNBOOK);
    expect(existsSync(result.file!)).toBe(true);
    expect(policyRepo.stopped(t.db)).toBeDefined(); // not applied stops writes
  });
});
