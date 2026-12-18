// scripts/live/ipv4.ts against the fake Deco: a live-only script, so it gets an
// injected env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { runIpv4 } from "../../../scripts/live/ipv4.ts";
import { ENABLED_GUARDED } from "./denylist.ts";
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

// The amendment the user has not approved yet: tests turn IPV4_SET on for themselves only.
const enable = (on: boolean) =>
  on
    ? (ENABLED_GUARDED as Set<number>).add(OP_SET)
    : (ENABLED_GUARDED as Set<number>).delete(OP_SET);

beforeEach(() => {
  enable(true);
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
  enable(false);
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
    db: t.db,
    step: "ping-writeback",
    yes: true,
    confirm: "wan",
    link: "ethernet",
    outDir: out,
    probe,
    ask: keep,
    print: (line) => lines.push(line),
    makeSession: () => {
      const f = fake!;
      const session = new DecoSession({
        db: t.db,
        config: { host: f.host, email: f.email, password: f.password },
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
    enable(false);
    const r = await run();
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
