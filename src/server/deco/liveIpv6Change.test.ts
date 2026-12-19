// scripts/live/ipv6-change.ts against the fake Deco: it is a live-only script,
// so it gets an injected env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { runIpv6Change } from "../../../scripts/live/ipv6-change.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { snapshotsRepo } from "../repos/snapshotsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeBehavior, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const OP_IPV6_GET = 0x4006;
const LIVE = parseEnv({ DECO_MODE: "live" });
const ON = loadFixtures().reads.get(OP_IPV6_GET);

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

beforeEach(() => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-ipv6c-"));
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

// The shipped fixture is our M4's on-read.
async function start(
  ipv6: unknown = ON,
  opts: { behavior?: Partial<FakeBehavior>; internet?: unknown } = {},
) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  reads.set(OP_IPV6_GET, ipv6);
  if (opts.internet) reads.set(0x400c, opts.internet);
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp }, behavior: opts.behavior });
}

const run = (over: Partial<Parameters<typeof runIpv6Change>[0]> = {}) =>
  runIpv6Change({
    env: LIVE,
    db: t.db,
    step: "off",
    yes: true,
    confirm: "ipv6",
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

const saveOnSnapshot = () =>
  snapshotsRepo.insert(t.db, {
    opcode: OP_IPV6_GET,
    name: "IPV6_GET",
    json: ON,
    readAt: 1,
    firmware: "1.8.2",
  });

describe("live:ipv6-change (against the fake Deco)", () => {
  it("--step off: one {enable_ipv6:false} job, then the post-step reads", async () => {
    await start();
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toEqual([{ operation: "set", params: { enable_ipv6: false } }]);
    expect(fake!.stats.writes).toBe(1);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved).toMatchObject({
      step: "off",
      jobs: [{ state: "done" }],
      finalRead: { enable_ipv6: false },
      ipv4: { after: { dial_status: "connected", inet_status: "online" } },
    });
    expect(lines.join("\n")).toContain("IPv4 after the step");
  });

  it("--step assigned: a real change from on, two jobs in the M4 order", async () => {
    await start();
    const r = await run({ step: "assigned", to: "dhcpv6" });
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toHaveLength(2);
    expect(fake!.stats.writes).toBe(2);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved.jobs.map((j: { state: string }) => j.state)).toEqual(["done", "done"]);
    expect(saved.finalRead.lan.assigned_type).toBe("dhcpv6");
  });

  it("--step on: off -> on from the last on-snapshot, two jobs", async () => {
    await start({ enable_ipv6: false });
    saveOnSnapshot();
    const r = await run({ step: "on" });
    expect(r.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    expect(JSON.parse(readFileSync(r.file!, "utf8")).finalRead).toMatchObject({
      enable_ipv6: true,
      wan: { dial_type: "pppoev6" },
    });
  });

  it("--step on seeded from a snapshot with an unverified shape is refused, nothing sent", async () => {
    const seeds: Record<string, unknown> = {
      "dynamic_ipv6 (not pppoev6)": {
        ...(ON as object),
        wan: { ...(ON as { wan: object }).wan, dial_type: "dynamic_ipv6" },
      },
      "manual DNS": {
        ...(ON as object),
        wan: {
          ...(ON as { wan: object }).wan,
          enable_auto_dns: false,
          ip_info: { ...(ON as { wan: { ip_info: object } }).wan.ip_info, dns1: "2001:db8::53" },
        },
      },
    };
    for (const [name, seed] of Object.entries(seeds)) {
      lines.length = 0;
      await start({ enable_ipv6: false });
      snapshotsRepo.insert(t.db, {
        opcode: OP_IPV6_GET,
        name: "IPV6_GET",
        json: seed,
        readAt: 1,
        firmware: "1.8.2",
      });
      const r = await run({ step: "on" });
      expect(r.exitCode, name).toBe(2);
      expect(fake!.stats.writes, name).toBe(0);
      expect(lines.join("\n"), name).toMatch(/below m4-verified/);
      await fake!.stop();
      fake = undefined;
    }
  });

  it("--allow-shape names the unverified shape a run may send (dry run)", async () => {
    await start({ enable_ipv6: false });
    snapshotsRepo.insert(t.db, {
      opcode: OP_IPV6_GET,
      name: "IPV6_GET",
      json: {
        ...(ON as object),
        wan: { ...(ON as { wan: object }).wan, dial_type: "dynamic_ipv6" },
      },
      readAt: 1,
      firmware: "1.8.2",
    });
    const no = await run({ step: "on", dryRun: true });
    expect(no.exitCode).toBe(2);
    const ok = await run({ step: "on", dryRun: true, allowShapes: ["dynamic-ipv6", "unknown"] });
    expect(ok.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(0);
  });

  it("--step on without a saved on-snapshot sends nothing", async () => {
    await start({ enable_ipv6: false });
    const r = await run({ step: "on" });
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/no saved IPV6_GET/);
  });

  it("refuses a step that does not fit the state, or is not a change", async () => {
    await start({ enable_ipv6: false });
    expect((await run({ step: "off" })).exitCode).toBe(1);
    await fake!.stop();
    await start();
    expect((await run({ step: "on" })).exitCode).toBe(1);
    expect((await run({ step: "assigned", to: "slaac" })).exitCode).toBe(1);
    expect((await run({ step: "assigned", to: "bogus" })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("--dry-run prints every body and writes nothing", async () => {
    await start();
    const r = await run({
      step: "assigned",
      to: "dhcpv6",
      dryRun: true,
      link: undefined,
      confirm: undefined,
    });
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toHaveLength(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("needs --link ethernet and --confirm, and refuses when writes are stopped", async () => {
    await start();
    expect((await run({ link: "wifi" })).exitCode).toBe(2);
    expect((await run({ confirm: undefined })).exitCode).toBe(2);
    expect(fake!.stats.connections).toBe(0);
    policyRepo.stop(t.db, { reason: "test", jobId: 1, at: 1 });
    expect((await run()).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a wrong --confirm word is refused by the gate: nothing sent", async () => {
    await start();
    const r = await run({ confirm: "yes" });
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/unconfirmed/);
  });

  describe("the cycle steps: change, read back, restore, read back (one run)", () => {
    const allow = (shape: string) => ({ allowShapes: [shape, "unknown"] });
    const cases = [
      {
        step: "pd-off",
        allow: "pd-off",
        extra: {},
        want: (r: any) => r.wan.enable_prefix_delegation === false,
        // the changed key in the first full body
        key: (p: any) => p.wan.enable_prefix_delegation === false,
      },
      {
        step: "dns-manual",
        allow: "dns-manual",
        extra: { dns1: "2001:db8::53", dns2: "2001:db8::54" },
        want: (r: any) => r.wan.enable_auto_dns === false && r.wan.ip_info.dns1 === "2001:db8::53",
        key: (p: any) => p.wan.ip_info?.dns1 === "2001:db8::53" && p.wan.enable_auto_dns === false,
      },
      {
        step: "get-addr",
        allow: "get-addr-other",
        extra: { to: "stateful" },
        want: (r: any) => r.wan.get_addr_type === "stateful",
        key: (p: any) => p.wan.get_addr_type === "stateful",
      },
      {
        step: "assigned-other",
        allow: "assigned-nd-proxy-rdnss",
        extra: { to: "nd_proxy" },
        want: (r: any) => r.lan.assigned_type === "nd_proxy",
        key: (p: any) => p.lan?.assigned_type === "nd_proxy",
      },
      {
        step: "assigned-other",
        allow: "assigned-nd-proxy-rdnss",
        extra: { to: "rdnss" },
        want: (r: any) => r.lan.assigned_type === "rdnss",
        key: (p: any) => p.lan?.assigned_type === "rdnss",
      },
    ];

    for (const c of cases) {
      it(`${c.step} ${JSON.stringify(c.extra)}: changed, read back, restored, read back; IPv4 checked three times`, async () => {
        await start();
        const r = await run({ step: c.step, ...c.extra, ...allow(c.allow) });
        expect(r.exitCode, lines.join("\n")).toBe(0);
        // two requests each way on this firmware (no wan_version)
        expect(fake!.stats.writes).toBe(4);
        expect(r.bodies).toHaveLength(2);
        expect((r.bodies as any[]).some((b) => c.key(b.params))).toBe(true);
        const saved = JSON.parse(readFileSync(r.file!, "utf8"));
        expect(saved.cycle).toBe(true);
        expect(saved.jobs.map((j: { state: string }) => j.state)).toEqual(Array(4).fill("done"));
        expect(saved.ipv4.points.map((p: { label: string }) => p.label)).toEqual([
          "before the change",
          "after the change",
          "after the restore",
        ]);
        for (const p of saved.ipv4.points) {
          expect(p).toMatchObject({ dial_status: "connected", inet_status: "online" });
        }
        // the change really happened in between (the log shows it) and the end is the original
        expect(lines.join("\n")).toContain("IPV6_GET after the change");
        expect(c.want(JSON.parse(JSON.stringify(saved.finalRead)))).toBe(false);
        expect(saved.finalRead.wan).toMatchObject({
          dial_type: "pppoev6",
          get_addr_type: "auto",
          enable_prefix_delegation: true,
          enable_auto_dns: true,
        });
        expect(saved.finalRead.lan.assigned_type).toBe("slaac");
        expect(lines.join("\n")).toContain("restored: the final read matches the original");
      });
    }

    it("is refused without --allow-shape for each shape, nothing sent", async () => {
      await start();
      const r = await run({ step: "pd-off" });
      expect(r.exitCode).toBe(2);
      expect(fake!.stats.writes).toBe(0);
      expect(lines.join("\n")).toMatch(/pd-off/);
    });

    it("--dry-run prints the change and the restore bodies, and writes nothing", async () => {
      await start();
      const r = await run({
        step: "pd-off",
        ...allow("pd-off"),
        dryRun: true,
        link: undefined,
        confirm: undefined,
      });
      expect(r.exitCode).toBe(0);
      expect(fake!.stats.writes).toBe(0);
      const out = lines.join("\n");
      expect(out).toContain("to put the original back");
      expect(out).toContain('"enable_prefix_delegation":false');
      expect(out).toContain('"enable_prefix_delegation":true');
    });

    it("refuses when IPv6 is off, and a step that is not a change or lacks its argument", async () => {
      await start({ enable_ipv6: false });
      expect((await run({ step: "pd-off", ...allow("pd-off") })).exitCode).toBe(1);
      expect(fake!.stats.writes).toBe(0);
      await fake!.stop();
      await start();
      for (const over of [
        { step: "get-addr", to: "auto" }, // already that
        { step: "get-addr", to: "bogus" },
        { step: "assigned-other", to: "slaac" },
        { step: "dns-manual" },
        { step: "dns-manual", dns1: "not-an-address" },
        { step: "pd-off", dns1: "2001:db8::1" },
      ]) {
        const r = await run({ ...over, allowShapes: ["get-addr-other", "dns-manual", "unknown"] });
        expect(r.exitCode, JSON.stringify(over)).not.toBe(0);
      }
      expect(fake!.stats.writes).toBe(0);
    });

    it("stops at once when the change does not stick: no restore, no retry", async () => {
      await start(ON, { behavior: { writesStick: false } });
      const r = await run({ step: "pd-off", ...allow("pd-off") });
      expect(r.exitCode).toBe(1);
      expect(lines.join("\n")).toMatch(/STOPPED/);
      // the first request was sent; nothing after it
      expect(fake!.stats.writes).toBe(1);
      expect(lines.join("\n")).toContain("The original settings, to set back by hand");
      expect(policyRepo.stopped(t.db)).toBeTruthy();
    });

    it("stops before anything is sent when IPv4 is not connected and online", async () => {
      const net = structuredClone(loadFixtures().reads.get(0x400c)) as any;
      net.ipv4.dial_status = "disconnected";
      await start(ON, { internet: net });
      const r = await run({ step: "pd-off", ...allow("pd-off") });
      expect(r.exitCode).toBe(1);
      expect(fake!.stats.writes).toBe(0);
      expect(lines.join("\n")).toMatch(/STOPPED: IPv4 is not connected and online before/);
    });
  });
});
