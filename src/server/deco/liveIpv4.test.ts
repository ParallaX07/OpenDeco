// scripts/live/ipv4.ts against the fake Deco: a live-only script, so it gets an
// injected env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { runIpv4 } from "../../../scripts/live/ipv4.ts";
import { policyRepo } from "../gate/policy.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const OP_IPV4_GET = 0x4004;
const OP_INTERNET_GET = 0x400c;
const OP_SET = 0x4005;
const LIVE = parseEnv({ DECO_MODE: "live" });
const SECRET = "hunter2-the-pppoe-secret";
const probe = { ping: async () => "reply" as const, resolve: async () => true };

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

// The amendment the user has not approved yet: the tests inject their own enabled set.
const ENABLED: ReadonlySet<number> = new Set([OP_SET]);
const NOTHING: ReadonlySet<number> = new Set();

beforeEach(() => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-ipv4-"));
  lines = [];
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 300,
    lockNeverClosedCutoffMs: 60,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    rollbackConfirmMs: 400,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    liveKeepPollMs: 10,
    wanReadbackSettleMs: 10,
    wanPppoeSettleMs: 10,
    wanPppoeCheckGapMs: 10,
  });
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  await fake?.stop();
  fake = undefined;
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

// Our M4's reads, with a known PPPoE secret in INTERNET_GET (the fixture masks it).
async function start(opts: { ipv4?: (v: any) => any; firmware?: string } = {}) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  const net = structuredClone(reads.get(OP_INTERNET_GET)) as any;
  net.ipv4.user_info.password = SECRET;
  reads.set(OP_INTERNET_GET, net);
  if (opts.ipv4) reads.set(OP_IPV4_GET, opts.ipv4(structuredClone(reads.get(OP_IPV4_GET))));
  fake = await startFakeDeco({
    fixtures: { reads, tdp: base.tdp },
    ...(opts.firmware && { behavior: { firmware: opts.firmware } }),
  });
}

// "keep" at the Keep/Revert question, the word at the word question.
const keep = async (q: string) => (q.startsWith("keep") ? "keep" : "wan");

const run = (over: Partial<Parameters<typeof runIpv4>[0]> = {}) =>
  runIpv4({
    env: LIVE,
    panelRunning: async () => false,
    db: t.db,
    step: "ping-writeback",
    yes: true,
    confirm: "wan",
    link: "ethernet",
    outDir: out,
    probe,
    ask: keep,
    enabledGuarded: ENABLED,
    print: (line) => lines.push(line),
    makeSession: () => {
      const f = fake!;
      const session = new DecoSession({
        db: t.db,
        config: { host: f.host, email: f.email, password: f.password },
        enabledGuarded: ENABLED,
        discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      return session;
    },
    ...over,
  });

const record = (r: { file: string | null }) => JSON.parse(readFileSync(r.file!, "utf8"));

describe("live:ipv4 (against the fake Deco)", () => {
  it("ping-writeback: the current value, one done job, kept; before and after recorded", async () => {
    await start();
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toEqual([{ operation: "set", params: { wan: { enable_ping: true } } }]);
    expect(fake!.stats.writes).toBe(1);
    const rec = record(r);
    expect(rec).toMatchObject({
      step: "ping-writeback",
      job: { state: "done", rollbackState: "kept" },
      pppoeAccountUnchanged: true,
      before: { line: { dial_status: "connected", inet_status: "online", username: "user-1" } },
      after: { line: { dial_status: "connected", inet_status: "online", username: "user-1" } },
    });
    for (const k of ["IPV4_GET", "IPV6_GET", "INTERNET_GET"]) {
      expect(rec.before[k], k).toBeDefined();
      expect(rec.after[k], k).toBeDefined();
    }
    expect(lines.join("\n")).toContain("session released");
  });

  it("the check still has its link when the session would go idle before a full lock ends", async () => {
    await start();
    // As on the real Deco: idle release (2 min) before the full lockout, port never closed.
    const undo = overrideLimits({
      sessionIdleReleaseMs: 500,
      postWriteLockoutMs: 1_500,
      rollbackConfirmMs: 2_000,
    });
    const r = await run();
    undo();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(record(r)).toMatchObject({ job: { state: "done", rollbackState: "kept" } });
    // The session did go idle: the script logged in again for its reads after the hold.
    expect(fake!.stats.logins).toBeGreaterThan(1);
  });

  it("ping-flip then ping-restore (from the flip's record)", async () => {
    await start();
    const flip = await run({ step: "ping-flip" });
    expect(flip.exitCode).toBe(0);
    expect(flip.bodies).toEqual([{ operation: "set", params: { wan: { enable_ping: false } } }]);
    const back = await run({ step: "ping-restore" });
    expect(back.exitCode).toBe(0);
    expect(back.bodies).toEqual([{ operation: "set", params: { wan: { enable_ping: true } } }]);
    expect(fake!.stats.writes).toBe(2);
  });

  it("ping-restore without a ping-flip record is refused", async () => {
    await start();
    const r = await run({ step: "ping-restore" });
    expect(r.exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("dns-manual then dns-auto: the round trip, bodies per wan.md", async () => {
    await start();
    expect((await run({ step: "pppoe-writeback" })).exitCode).toBe(0);
    const manual = await run({ step: "dns-manual", dns1: "1.1.1.1", dns2: "9.9.9.9" });
    expect(manual.exitCode).toBe(0);
    expect(manual.bodies).toEqual([
      {
        operation: "set",
        params: {
          wan: {
            dial_type: "pppoe",
            support_mtu_size: true,
            enable_auto_dns: false,
            mtu_size: 1480,
            ip_info: { dns1: "1.1.1.1", dns2: "9.9.9.9" },
          },
        },
      },
    ]);
    // Kept (the default answer): Manual DNS is live, so dns-auto applies.
    const auto = await run({ step: "dns-auto" });
    expect(auto.exitCode).toBe(0);
    expect(auto.bodies).toEqual([
      {
        operation: "set",
        params: {
          wan: {
            dial_type: "pppoe",
            support_mtu_size: true,
            enable_auto_dns: true,
            mtu_size: 1480,
          },
        },
      },
    ]);
    expect(record(auto)).toMatchObject({ job: { state: "done" }, pppoeAccountUnchanged: true });
  });

  it("on a PPPoE line both DNS steps refuse until a pppoe-writeback has finished", async () => {
    await start();
    const r = await run({ step: "dns-manual", dns1: "1.1.1.1" });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/pppoe-writeback first/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("pppoe-writeback: the same type, no credentials in the body", async () => {
    await start();
    const r = await run({ step: "pppoe-writeback" });
    expect(r.exitCode).toBe(0);
    expect(JSON.stringify(r.bodies)).not.toMatch(/user_info|password|service_info/);
    expect(fake!.stats.writes).toBe(1);
  });

  it("Revert sends the snapshot back; no answer lets the gate's timer revert", async () => {
    await start();
    const reverted = await run({
      step: "ping-flip",
      ask: async (q) => (q.startsWith("keep") ? "revert" : "wan"),
    });
    expect(reverted.exitCode).toBe(0);
    expect(record(reverted).job.rollbackState).toBe("reverted");
    expect(fake!.stats.writes).toBe(2);
    await fake!.stop();
    await start();
    const silent = await run({
      step: "ping-flip",
      ask: (q, signal) =>
        q.startsWith("keep")
          ? new Promise<string>((_, no) =>
              signal?.addEventListener("abort", () => no(new Error("aborted"))),
            )
          : Promise.resolve("wan"),
    });
    expect(silent.exitCode).toBe(0);
    expect(["expired", "reverted"]).toContain(record(silent).job.rollbackState);
    expect(fake!.stats.writes).toBe(2);
  });

  it("reads that fail after the step revert the change at once, not leave it pending", async () => {
    await start();
    let armed = false;
    const r = await run({
      step: "ping-flip",
      print: (line) => {
        lines.push(line);
        if (/^job \d+: done/.test(line)) armed = true;
      },
      makeSession: () => {
        const f = fake!;
        const session = new (class extends DecoSession {
          override async read(op: number, opts?: Parameters<DecoSession["read"]>[1]) {
            if (armed && op === 0x4004) {
              armed = false; // one failure: the script's own IPV4_GET re-read
              throw new Error("boom");
            }
            return super.read(op, opts);
          }
        })({
          db: t.db,
          config: { host: f.host, email: f.email, password: f.password },
          enabledGuarded: ENABLED,
          discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
        });
        sessions.push(session);
        return session;
      },
    });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/STOPPED: the reads after the step failed/);
    // the change and its revert were both sent, and writes are stopped afterwards
    expect(fake!.stats.writes).toBe(2);
    expect(record(r).job.rollbackState).toBe("reverted");
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  it("refuses a missing or wrong step, a wrong shape for the step, and missing flags; nothing sent", async () => {
    await start();
    expect((await run({ step: undefined })).exitCode).toBe(2);
    expect((await run({ step: "ping" })).exitCode).toBe(2);
    expect((await run({ step: "dns-manual" })).exitCode).toBe(2);
    expect((await run({ step: "dns-manual", dns1: "not-an-ip" })).exitCode).toBe(2);
    expect((await run({ step: "ping-flip", dns1: "1.1.1.1" })).exitCode).toBe(2);
    expect((await run({ confirm: undefined })).exitCode).toBe(2);
    expect((await run({ link: "wifi" })).exitCode).toBe(2);
    expect((await run({ env: parseEnv({ DECO_MODE: "fake" }) })).exitCode).toBe(2);
    // The Deco is not in the state the step needs.
    expect((await run({ step: "dns-auto" })).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a PPPoE step on a Dynamic IP line is refused", async () => {
    await start({ ipv4: (v) => ({ ...v, wan: { ...v.wan, dial_type: "dynamic_ip" } }) });
    const r = await run({ step: "pppoe-writeback" });
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a firmware other than the verified one sends nothing", async () => {
    await start({ firmware: "1.9.0 Build 20260101 Rel. 1" });
    const r = await run();
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/firmware/);
  });

  it("cannot send while IPV4_SET is not in ENABLED_GUARDED (no login either)", async () => {
    await start();
    const r = await run({ enabledGuarded: NOTHING });
    expect(r.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/ENABLED_GUARDED/);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.logins).toBe(0);
  });

  it("--dry-run prints the body and writes nothing", async () => {
    await start();
    const r = await run({
      dryRun: true,
      confirm: undefined,
      link: undefined,
    });
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toHaveLength(1);
    expect(fake!.stats.writes).toBe(0);
    // One login, the one admin session let go, and no PPPoE secret in the output.
    expect(fake!.stats.logins).toBe(1);
    expect(sessions.at(-1)!.status().state).not.toBe("connected");
    const out = lines.join("\n");
    expect(out).toContain("session released");
    expect(out).not.toContain(SECRET);
  });

  it("a setting the body did not name changing stops the sequence, line by line", async () => {
    await start({ ipv4: (v) => ({ ...v, wan: { ...v.wan, dial_type: "dynamic_ip" } }) });
    const tweaked = (f: FakeDeco) => {
      const session = new (class extends DecoSession {
        override async read(op: number, opts?: Parameters<DecoSession["read"]>[1]) {
          const r = await super.read(op, opts);
          const res = r.result as any;
          if (f.stats.writes === 0 || !res) return r;
          if (op === 0x4004) res.wan = { ...res.wan, mtu_size: 1234 };
          if (op === 0x4006) res.enable_ipv6 = !res.enable_ipv6;
          return r;
        }
      })({
        db: t.db,
        config: { host: f.host, email: f.email, password: f.password },
        enabledGuarded: ENABLED,
        discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      return session;
    };
    const r = await run({ step: "ping-flip", makeSession: () => tweaked(fake!) });
    expect(r.exitCode).toBe(1);
    const out = lines.join("\n");
    expect(out).toMatch(/UNEXPECTED CHANGE: IPV4_GET wan\.mtu_size/);
    expect(out).toMatch(/UNEXPECTED CHANGE: IPV6_GET enable_ipv6/);
  });

  it("the PPPoE password is in no output line and no record", async () => {
    await start();
    const r = await run({ step: "pppoe-writeback" });
    expect(lines.join("\n")).not.toContain(SECRET);
    expect(readFileSync(r.file!, "utf8")).not.toContain(SECRET);
    await run({ step: "ping-flip" });
    expect(lines.join("\n")).not.toContain(SECRET);
  });
});
