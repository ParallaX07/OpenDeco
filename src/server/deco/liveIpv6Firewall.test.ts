// scripts/live/ipv6-firewall.ts against the fake Deco: it is a live-only script,
// so it gets an injected env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { runIpv6Firewall } from "../../../scripts/live/ipv6-firewall.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeBehavior, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const OP_IPV6_GET = 0x4006;
const OP_FIREWALL = 0x4230;
const OP_INTERNET = 0x400c;
const LIVE = parseEnv({ DECO_MODE: "live" });
const NAME_B64 = Buffer.from("deco-panel-test", "utf8").toString("base64");

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

beforeEach(() => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-ipv6fw-"));
  lines = [];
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
  for (const s of sessions.splice(0)) await s.close();
  await fake?.stop();
  fake = undefined;
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

// The shipped fixtures (IPv6 on, an empty rule list) with a working IPv6 line: the
// recorded reads are from a line that gave no prefix.
async function start(
  opts: {
    ipv6?: unknown;
    net6?: string;
    prefix?: string;
    list?: unknown;
    behavior?: Partial<FakeBehavior>;
  } = {},
) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  const v6 = structuredClone(reads.get(OP_IPV6_GET)) as { lan: { prefix: string } };
  v6.lan.prefix = opts.prefix ?? "2001:db8::";
  reads.set(OP_IPV6_GET, v6);
  const net = structuredClone(reads.get(OP_INTERNET)) as { ipv6: { inet_status: string } };
  net.ipv6.inet_status = opts.net6 ?? "online";
  reads.set(OP_INTERNET, net);
  if (opts.ipv6) reads.set(OP_IPV6_GET, opts.ipv6);
  if (opts.list) reads.set(OP_FIREWALL, opts.list);
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp }, behavior: opts.behavior });
}

const run = (over: Partial<Parameters<typeof runIpv6Firewall>[0]> = {}) =>
  runIpv6Firewall({
    env: LIVE,
    panelRunning: async () => false,
    db: t.db,
    yes: true,
    confirm: "ipv6-firewall",
    link: "ethernet",
    outDir: out,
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

describe("live:ipv6-firewall (against the fake Deco)", () => {
  it("adds one rule, sees it, removes it, sees it gone; IPv4 checked at every point", async () => {
    await start();
    const r = await run();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    expect(r.bodies).toEqual([
      {
        operation: "add",
        params: {
          firewall_list: [{ ip: "2001:db8::dec0", port: 58210, protocol: "tcp", name: NAME_B64 }],
        },
      },
    ]);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved.jobs.map((j: { write: string; state: string }) => [j.write, j.state])).toEqual([
      ["IPV6_FIREWALL_LIST_ADD", "done"],
      ["IPV6_FIREWALL_LIST_REMOVE", "done"],
    ]);
    expect(saved.lists).toMatchObject([
      {
        label: "after the add",
        count: 1,
        ours: true,
        entries: [{ portType: "number", protocol: "tcp", ipAsSent: true, nameAsSent: true }],
      },
      { label: "after the remove", count: 0, ours: false, entries: [] },
    ]);
    expect(saved.ipv4.map((p: { label: string }) => p.label)).toEqual([
      "before the add",
      "after the add",
      "after the remove",
    ]);
    for (const p of saved.ipv4) {
      expect(p).toMatchObject({ dial_status: "connected", inet_status: "online" });
    }
    expect(lines.join("\n")).toContain("removed: the list is back to what it was");
    // the Deco's own list is empty again
    expect(fake!.stats.requests[OP_FIREWALL]).toBeGreaterThan(0);
  });

  it("--ip and --port choose the rule; a bad address or port is refused before login", async () => {
    await start();
    const r = await run({ ip: "2001:db8:1::7", port: 61000, dryRun: true, link: undefined });
    expect(r.exitCode).toBe(0);
    expect(JSON.stringify(r.bodies)).toContain("61000");
    for (const over of [{ ip: "192.0.2.1" }, { port: 0 }, { port: 70000 }]) {
      const bad = await run({ ...over, dryRun: true });
      expect(bad.exitCode, JSON.stringify(over)).toBe(2);
    }
    expect(fake!.stats.writes).toBe(0);
  });

  it("--protocol sends udp or all as asked, and leaves the user's own rule alone", async () => {
    const mine = { id: "0", ip: "2001:db8::9", port: "5000", protocol: "all", name: "eA==" };
    for (const protocol of ["udp", "all"]) {
      await start({ list: { firewall_list_limit: 32, firewall_list: [mine] } });
      const r = await run({ protocol });
      expect(r.exitCode, lines.join("\n")).toBe(0);
      expect(r.bodies).toMatchObject([{ params: { firewall_list: [{ protocol }] } }]);
      const saved = JSON.parse(readFileSync(r.file!, "utf8"));
      expect(saved.lists).toMatchObject([
        { count: 2, ours: true, entries: [{ protocol }] },
        { count: 1, ours: false },
      ]);
      await fake!.stop();
      fake = undefined;
    }
  });

  it("--edit changes only its own rule in place, then removes it", async () => {
    const mine = { id: "0", ip: "2001:db8::9", port: "5000", protocol: "all", name: "eA==" };
    await start({ list: { firewall_list_limit: 32, firewall_list: [mine] } });
    const r = await run({ edit: true });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved.jobs.map((j: { write: string; state: string }) => [j.write, j.state])).toEqual([
      ["IPV6_FIREWALL_LIST_ADD", "done"],
      ["IPV6_FIREWALL_LIST_MODIFY", "done"],
      ["IPV6_FIREWALL_LIST_REMOVE", "done"],
    ]);
    expect(saved.lists).toMatchObject([
      { count: 2, entries: [{ id: "1", protocol: "tcp" }] },
      { count: 2, entries: [{ id: "1", protocol: "udp", nameAsSent: true, ipAsSent: true }] },
      { count: 1, ours: false },
    ]);
    expect(fake!.stats.writes).toBe(3);
  });

  it("a refused edit stops the run: no remove, the record kept, both names in the cleanup", async () => {
    await start({ behavior: { rejectOpcodes: { 0x4233: 1 } } });
    const r = await run({ edit: true });
    expect(r.exitCode).toBe(1);
    expect(r.file).not.toBeNull();
    expect(fake!.stats.requests[0x4233]).toBe(1);
    expect(fake!.stats.requests[0x4232] ?? 0).toBe(0);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    const text = lines.join("\n");
    expect(text).toContain('"deco-panel-test" (port 58210, TCP) or "deco-panel-test-edited"');
  });

  it("refuses an unknown --protocol before login", async () => {
    await start();
    for (const protocol of ["", "TCP", "icmp"]) {
      expect((await run({ protocol })).exitCode, protocol).toBe(2);
    }
    expect(fake!.stats.connections).toBe(0);
  });

  it("--dry-run prints the add body and the remove shape and writes nothing", async () => {
    await start();
    const r = await run({ dryRun: true, link: undefined, confirm: undefined });
    expect(r.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toContain('"operation":"remove"');
    expect(lines.join("\n")).toContain("dry run: nothing was written");
  });

  it("refuses while IPv6 is off, and when a rule with the name is already there; nothing sent", async () => {
    await start({ ipv6: { enable_ipv6: false } });
    const off = await run();
    expect(off.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/STOPPED: IPv6 is off/);
    expect(fake!.stats.writes).toBe(0);
    await fake!.stop();
    lines.length = 0;
    await start({
      list: {
        firewall_list_limit: 32,
        firewall_list: [
          { id: "1", ip: "2001:db8::1", port: 58210, protocol: "tcp", name: NAME_B64 },
        ],
      },
    });
    const dup = await run();
    expect(dup.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/already in the list/);
    expect(lines.join("\n")).toContain("Manual cleanup");
    expect(fake!.stats.writes).toBe(0);
  });

  it("refuses while the Deco reports no LAN prefix or IPv6 is not online; nothing sent", async () => {
    for (const bad of [{ prefix: "" }, { net6: "offline" }]) {
      lines.length = 0;
      await start(bad);
      expect((await run()).exitCode, JSON.stringify(bad)).toBe(1);
      expect(lines.join("\n")).toMatch(/no LAN prefix or IPv6 is not online/);
      expect(fake!.stats.writes).toBe(0);
      expect(policyRepo.stopped(t.db)).toBeUndefined();
      await fake!.stop();
      fake = undefined;
    }
  });

  it("needs --link ethernet and --confirm, the typed word, and refuses when writes are stopped", async () => {
    await start();
    expect((await run({ link: "wifi" })).exitCode).toBe(2);
    expect((await run({ confirm: undefined })).exitCode).toBe(2);
    expect(fake!.stats.connections).toBe(0);
    const wrong = await run({ confirm: "yes" });
    expect(wrong.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/unconfirmed/);
    expect(fake!.stats.writes).toBe(0);
    policyRepo.stop(t.db, { reason: "test", jobId: 1, at: 1 });
    expect((await run()).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("keeps a rule that was already there, and removes only its own", async () => {
    const mine = { id: "0", ip: "2001:db8::9", port: "5000", protocol: "all", name: "eA==" };
    await start({ list: { firewall_list_limit: 32, firewall_list: [mine] } });
    const r = await run();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(JSON.parse(readFileSync(r.file!, "utf8")).ruleId).toBe("1");
    expect(lines.join("\n")).toContain('other rules after the remove: ids ["0"] -> ["0"]');
  });

  it("a failed remove stops at once, prints the manual cleanup, and does not retry", async () => {
    await start({ behavior: { rejectOpcodes: { 0x4232: 1 } } });
    const r = await run();
    expect(r.exitCode).toBe(1);
    const text = lines.join("\n");
    expect(text).toMatch(/STOPPED/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect(text).toContain("Manual cleanup: open the Deco app -> Internet Connection -> IPv6");
    expect(text).toContain("deco-panel-test");
    // one add, one (failed) remove: no second remove
    expect(fake!.stats.requests[0x4232]).toBe(1);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved.jobs.map((j: { state: string }) => j.state)).toEqual(["done", "failed"]);
  });

  it("a failed add still prints the manual cleanup (the rule may have landed)", async () => {
    await start({ behavior: { rejectOpcodes: { 0x4231: 1 } } });
    const r = await run();
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toContain(
      "Manual cleanup: open the Deco app -> Internet Connection -> IPv6",
    );
    expect(fake!.stats.requests[0x4232] ?? 0).toBe(0);
    expect(lines.join("\n")).toContain(
      "firewall list after the failed add: 0 rule(s), ours absent",
    );
  });

  it("an add that does not stick stops writes before any remove", async () => {
    await start({ behavior: { writesStick: false } });
    const r = await run();
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/STOPPED/);
    expect(fake!.stats.requests[0x4232] ?? 0).toBe(0);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });
});
