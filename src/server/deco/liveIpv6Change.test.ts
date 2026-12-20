// scripts/live/ipv6-change.ts against the fake Deco: it is a live-only script,
// so it gets an injected env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { outageText, runIpv6Change } from "../../../scripts/live/ipv6-change.ts";
import {
  IPV6_ROLLBACK_CONFIRM_MS,
  IPV6_ROLLBACK_SETTLE_MS,
  ipv6AutoRevertNote,
  LOCK_NEVER_CLOSED_CUTOFF_MS,
  POST_WRITE_HOLD_MAX_MS,
  ROLLBACK_CONFIRM_MS,
  ROLLBACK_SETTLE_MS,
} from "../../shared/cadence.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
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
    rollbackConfirmMs: 400,
    ipv6RollbackConfirmMs: 400,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    ipv6RollbackCheckSettleMs: 30,
    rollbackBootGraceMs: 60_000,
    liveKeepPollMs: 20,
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

const run = (
  over: Partial<Parameters<typeof runIpv6Change>[0]> & {
    keep?: "keep" | "revert" | "none";
    dnsOk?: boolean;
  } = {},
) => {
  const { keep, dnsOk, ...rest } = over;
  return runIpv6Change({
    ask: (q, signal) => {
      if (q.startsWith("keep")) {
        if (keep === "none") {
          return new Promise<string>((_, no) => signal?.addEventListener("abort", () => no()));
        }
        return Promise.resolve(keep ?? "keep");
      }
      return Promise.resolve("");
    },
    probe: { ping: async () => "reply", resolve: async () => dnsOk ?? true },
    allowIpv6On: true,
    env: LIVE,
    panelRunning: async () => false,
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
    ...rest,
  });
};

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

  it("--step assigned: a real change from on, one job of two requests in the M4 order", async () => {
    await start();
    const r = await run({ step: "assigned", to: "dhcpv6" });
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toHaveLength(2);
    expect(fake!.stats.writes).toBe(2);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved.jobs.map((j: { state: string }) => j.state)).toEqual(["done"]);
    expect(saved.finalRead.lan.assigned_type).toBe("dhcpv6");
  });

  it("--step on: off -> on from the last on-snapshot, one job of two requests", async () => {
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

  it("the go-ahead names the worst-case outage before an automatic revert", async () => {
    await start();
    const r = await run({ step: "off", keep: "keep" });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(lines.join("\n")).toContain(outageText());
    // the deadline bounds it (a check with an unknown step never reverts early)
    expect(outageText()).toMatch(/about \d+-\d+ s after the write \(up to about \d+ s/);
    const restore = overrideLimits({
      lockNeverClosedCutoffMs: 25_000,
      rollbackCheckSettleMs: 30_000,
      ipv6RollbackCheckSettleMs: 30_000,
      rollbackConfirmMs: 90_000,
      ipv6RollbackConfirmMs: 90_000,
      postWriteLockoutMs: 150_000,
    });
    try {
      expect(outageText()).toContain("about 55-115 s after the write (up to about 240 s");
    } finally {
      restore();
    }
  });

  it("the panel's IPv6 note and the script's outage text give the same times, worst case included", () => {
    // the shipped values (this file shrinks them for the fake)
    const restore = overrideLimits({
      lockNeverClosedCutoffMs: LOCK_NEVER_CLOSED_CUTOFF_MS,
      postWriteLockoutMs: POST_WRITE_HOLD_MAX_MS,
      rollbackCheckSettleMs: ROLLBACK_SETTLE_MS,
      rollbackConfirmMs: ROLLBACK_CONFIRM_MS,
      ipv6RollbackCheckSettleMs: IPV6_ROLLBACK_SETTLE_MS,
      ipv6RollbackConfirmMs: IPV6_ROLLBACK_CONFIRM_MS,
    });
    try {
      for (const own of [false, true]) {
        const [, a, b, worst] = /about (\d+)-(\d+) s after the write \(up to about (\d+) s/.exec(
          outageText(own),
        )!;
        expect(ipv6AutoRevertNote(own)).toContain(
          `usually ${a}-${b} seconds after the write, and up to about ${worst} seconds`,
        );
      }
      // several minutes from the write, not the 2.5 a window alone suggests
      expect(ipv6AutoRevertNote()).toContain("usually 145-205 seconds");
      expect(ipv6AutoRevertNote()).toContain("up to about 330 seconds (5.5 min)");
      expect(ipv6AutoRevertNote(true)).toContain("usually 55-115 seconds");
      expect(ipv6AutoRevertNote(true)).toContain("up to about 240 seconds (4 min)");
    } finally {
      restore();
    }
  });

  it("refuses to start while the live database has a job in flight or waiting for Keep or Revert, or a panel runs", async () => {
    await start();
    const mk = (patch: Parameters<typeof writeJobsRepo.update>[2]) => {
      const id = writeJobsRepo.create(t.db, {
        area: "ipv6",
        name: "IPV6_SET",
        opcode: OP_IPV6_GET + 1,
        disruptive: true,
        requestJson: "{}",
        mode: "live",
        createdAt: 1,
        updatedAt: 1,
      });
      writeJobsRepo.update(t.db, id, patch, 1);
      return id;
    };
    const pending = mk({ state: "done", rollbackState: "pending" });
    let r = await run({ step: "off" });
    expect(r.exitCode).not.toBe(0);
    expect(lines.join("\n")).toMatch(new RegExp(`job ${pending} still waits for Keep or Revert`));
    writeJobsRepo.update(t.db, pending, { rollbackState: "kept" }, 2);
    const moving = mk({ state: "sending" });
    r = await run({ step: "off" });
    expect(r.exitCode).not.toBe(0);
    expect(lines.join("\n")).toMatch(new RegExp(`job ${moving} is still in flight`));
    writeJobsRepo.update(t.db, moving, { state: "failed" }, 2);
    r = await run({ step: "off", panelRunning: async () => true });
    expect(r.exitCode).not.toBe(0);
    expect(lines.join("\n")).toMatch(/a panel server is running/);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.connections).toBe(0);
  });

  it("--step on is refused without --allow-ipv6-on: nothing sent, no login", async () => {
    await start({ enable_ipv6: false });
    saveOnSnapshot();
    const r = await run({ step: "on", allowIpv6On: false });
    expect(r.exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.connections).toBe(0);
    expect(lines.join("\n")).toMatch(/offline on 19 Dec 2026/);
  });

  it("a failed connectivity check reverts the change on its own and exits 1", async () => {
    await start();
    const r = await run({ step: "assigned", to: "dhcpv6", keep: "none", dnsOk: false });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/REVERTED|reverted/i);
    // the change (2 requests) plus its restore (2 requests)
    expect(fake!.stats.writes).toBe(4);
  });

  it("--step off whose check fails is not reverted by turning IPv6 on: STOPPED, writes stopped, nothing more sent", async () => {
    await start();
    const r = await run({ step: "off", keep: "none", dnsOk: false });
    expect(r.exitCode).toBe(1);
    const text = lines.join("\n");
    expect(text).toMatch(/STOPPED: writes were stopped during the run/);
    expect(text).toContain("an automatic revert never turns IPv6 back on");
    expect(text).not.toMatch(/REVERTED/);
    expect(fake!.stats.writes).toBe(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  it("a write that does not stick leaves writes stopped in the panel", async () => {
    await start(ON, { behavior: { writesStick: false } });
    const r = await run({ step: "pd-off", allowShapes: ["pd-off", "not-template"] });
    expect(r.exitCode).toBe(1);
    expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: expect.any(Number) });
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
    const ok = await run({
      step: "on",
      dryRun: true,
      allowShapes: ["dynamic-ipv6", "not-template"],
    });
    expect(ok.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(0);
  });

  it("checks the gate's own undo bodies too, and never allows outside-apk", async () => {
    // IPv6 runs an untested Assigned Type: turning it off is tested, but the undo the gate
    // would send (restoreBodies of this read) puts rdnss back.
    const on = ON as { lan: object };
    await start({ ...on, lan: { ...on.lan, assigned_type: "rdnss" } });
    const no = await run({ step: "off", dryRun: true });
    expect(no.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/assigned-nd-proxy-rdnss/);
    const ok = await run({
      step: "off",
      dryRun: true,
      allowShapes: ["assigned-nd-proxy-rdnss", "not-template"],
    });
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
    const allow = (shape: string) => ({ allowShapes: [shape, "not-template"] });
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
        // one job for the change, one for the restore (two requests each)
        expect(saved.jobs.map((j: { state: string }) => j.state)).toEqual(["done", "done"]);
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

    it("a restore whose post-revert check fails stops writes and never sends the change again", async () => {
      await start();
      const r = await run({
        step: "pd-off",
        ...allow("pd-off"),
        // the line is fine until the restore has gone out, then DNS fails for good
        probe: { ping: async () => "reply", resolve: async () => fake!.stats.writes < 3 },
      });
      expect(r.exitCode, lines.join("\n")).toBe(1);
      // the change's two requests, then the Revert's two; nothing after
      expect(fake!.stats.writes).toBe(4);
      expect(policyRepo.stopped(t.db)!.reason).toMatch(/the line is not back after the revert/);
      expect(lines.join("\n")).toMatch(/STOPPED/);
    });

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
        const r = await run({
          ...over,
          allowShapes: ["get-addr-other", "dns-manual", "not-template"],
        });
        expect(r.exitCode, JSON.stringify(over)).not.toBe(0);
      }
      expect(fake!.stats.writes).toBe(0);
    });

    it("stops at once when the change does not stick: no restore, no retry", async () => {
      await start(ON, { behavior: { writesStick: false } });
      const r = await run({ step: "pd-off", ...allow("pd-off") });
      expect(r.exitCode).toBe(1);
      expect(lines.join("\n")).toMatch(/STOPPED/);
      // the change's one job (two requests) was sent; nothing after it
      expect(fake!.stats.writes).toBe(2);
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
      expect(lines.join("\n")).toMatch(
        /STOPPED: IPv4 was offline before the change \(link disconnected, internet online\)/,
      );
    });
  });
});
