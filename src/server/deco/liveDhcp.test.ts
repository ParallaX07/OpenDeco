// scripts/live/dhcp.ts against the fake Deco: a live-only script, so it gets an injected env, a
// temp "live" DB, a session pointed at the fake and the guarded opcodes the user has not approved
// yet injected as enabled.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { recordedDns, runDhcp } from "../../../scripts/live/dhcp.ts";
import { policyRepo } from "../gate/policy.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { overrideLimits } from "../testing/limits.ts";
import { isPublicUnicast } from "../../shared/lanRules.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const OP_DHCP_GET = 0x4213;
const OP_DHCP_SET = 0x4214;
const LIVE = parseEnv({ DECO_MODE: "live" });
const probe = { ping: async () => "reply" as const, resolve: async () => true };
const ENABLED: ReadonlySet<number> = new Set([OP_DHCP_SET, 0x4212]);
const NOTHING: ReadonlySet<number> = new Set();
const NETS = [{ name: "eth0", ip: "192.168.68.120", mask: "255.255.255.0" }];
const POOL = {
  start_ip: "192.168.68.100",
  end_ip: "192.168.68.250",
  dns1: "",
  dns2: "",
  gateway: "192.168.68.1",
  ip_amount_in_use: 5,
};

const CAPS = "| DHCP DNS (last recorded) | Primary auto / Secondary auto | x |\n";
let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let caps: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

beforeEach(async () => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-dhcp-"));
  caps = join(out, "router-state.md");
  writeFileSync(caps, CAPS);
  lines = [];
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lanReadbackSettleMs: 5,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 300,
    lockNeverClosedCutoffMs: 60,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    rollbackConfirmMs: 400,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    liveKeepPollMs: 10,
    lanLateApplyWaitMs: 120,
    lanRollbackConfirmMs: 520, // late-apply wait + rollbackConfirmMs
    lanLateWatchGapMs: 10,
  });
  const base = loadFixtures();
  fake = await startFakeDeco({ fixtures: { reads: base.reads, tdp: base.tdp } });
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  await fake?.stop();
  fake = undefined;
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

const keep = async (q: string) => (q.startsWith("keep") ? "keep" : "");
const run = (over: Partial<Parameters<typeof runDhcp>[0]> = {}) =>
  runDhcp({
    env: LIVE,
    panelRunning: async () => false,
    db: t.db,
    step: "dhcp-writeback",
    yes: true,
    confirm: "dhcp",
    link: "ethernet",
    outDir: out,
    stateFile: caps,
    probe,
    ask: keep,
    hostNets: () => NETS,
    enabledGuarded: ENABLED,
    print: (line) => lines.push(line),
    makeSession: () => {
      const f = fake!;
      const session = new DecoSession({
        db: t.db,
        config: { host: f.host, email: f.email, password: f.password },
        enabledGuarded: ENABLED,
        discover: (h) => discover(h, { port: f.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      return session;
    },
    ...over,
  });
const record = (r: { file: string | null }) => JSON.parse(readFileSync(r.file!, "utf8"));
const dnsNow = () => {
  const d = fake!.readState(OP_DHCP_GET) as { dns1: string; dns2: string };
  return [d.dns1, d.dns2];
};

describe("live:dhcp refusals (nothing is read or sent)", () => {
  it("a DNS change refuses when the router state file is missing", async () => {
    const r = await run({
      step: "dhcp-dns",
      dns1: "1.1.1.1",
      stateFile: join(out, "no-such-file.md"),
    });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/router-state\.example\.md/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("needs the step's arguments, --yes, the registry word, --link ethernet", async () => {
    for (const over of [
      { step: "lan-ip-change" },
      { step: "dhcp-dns" },
      { step: "dhcp-dns", dns1: "nope" },
      { step: "dhcp-dns", dns1: "203.0.113.2", dns2: "x" },
      { step: "dhcp-writeback", dns1: "203.0.113.2" },
      { step: "dhcp-writeback", yes: false },
      { step: "dhcp-writeback", confirm: undefined },
      { step: "dhcp-writeback", confirm: "lan-ip" },
      { step: "lan-ip-writeback", confirm: "dhcp" },
      { step: "dhcp-writeback", link: "wifi" },
      { step: "dhcp-writeback", env: parseEnv({}) },
    ]) {
      expect((await run(over)).exitCode, JSON.stringify(over)).toBe(2);
    }
    expect(fake!.stats.logins).toBe(0);
    expect(fake!.stats.writes).toBe(0);
  });

  it("sends nothing, and does not even log in, while the opcode is not in ENABLED_GUARDED", async () => {
    const r = await run({ enabledGuarded: NOTHING });
    expect(r.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/not in ENABLED_GUARDED/);
    expect(fake!.stats.logins).toBe(0);
  });

  it("--dry-run logs in once, only reads, prints the exact body and says it is not enabled", async () => {
    const r = await run({ enabledGuarded: NOTHING, yes: false, confirm: undefined, dryRun: true });
    expect(r).toMatchObject({ exitCode: 0, file: null });
    expect(r.bodies).toEqual([{ operation: "set", params: POOL }]);
    expect(lines.join("\n")).toMatch(/DHCP_SET \(0x4214\) is NOT in ENABLED_GUARDED/);
    expect(fake!.stats.logins).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    const lan = await run({
      step: "lan-ip-writeback",
      enabledGuarded: NOTHING,
      yes: false,
      dryRun: true,
    });
    expect(lan.bodies).toEqual([
      { operation: "set", params: { lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" } } },
    ]);
    expect(fake!.stats.writes).toBe(0);
  });
});

describe("live:dhcp steps", () => {
  it("dhcp-writeback: the fresh read as the body, one done job, kept, nothing moved", async () => {
    const r = await run();
    expect(r.exitCode).toBe(0);
    expect(r.bodies).toEqual([{ operation: "set", params: POOL }]);
    expect(record(r)).toMatchObject({
      step: "dhcp-writeback",
      write: "DHCP_SET",
      decision: "kept",
      job: { state: "done" },
      before: { dns: { dns1: "", dns2: "" } },
      after: { dns: { dns1: "", dns2: "" } },
    });
    expect(record(r).startedAtUtc).toMatch(/Z$/);
    expect(fake!.stats.writes).toBe(1);
    expect(lines.join("\n")).toContain("session released");
  });

  it("the check still has its link when the session would go idle before a full lock ends", async () => {
    // As on the real Deco: idle release (2 min) before the full lockout, port never closed.
    const undo = overrideLimits({
      sessionIdleReleaseMs: 500,
      postWriteLockoutMs: 1_500,
      rollbackConfirmMs: 2_000,
      lanRollbackConfirmMs: 2_120,
    });
    const r = await run();
    undo();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(record(r).decision).toBe("kept");
    // The session did go idle: the script logged in again for its reads after the hold.
    expect(fake!.stats.logins).toBeGreaterThan(1);
  });

  it("dhcp-dns kept, then dhcp-dns-restore puts the values before it back", async () => {
    const dns = await run({ step: "dhcp-dns", dns1: "203.0.113.2", dns2: "203.0.113.1" });
    expect(dns.exitCode).toBe(0);
    expect(dns.bodies).toEqual([
      { operation: "set", params: { ...POOL, dns1: "203.0.113.2", dns2: "203.0.113.1" } },
    ]);
    expect(lines.join("\n")).toMatch(
      /reconnect one test device.*Primary DNS 203\.0\.113\.2 and Secondary 203\.0\.113\.1/s,
    );
    expect(dnsNow()).toEqual(["203.0.113.2", "203.0.113.1"]);
    expect(record(dns)).toMatchObject({ decision: "kept", dnsBefore: { dns1: "", dns2: "" } });
    // a second change before the restore would lose the original values
    expect((await run({ step: "dhcp-dns", dns1: "203.0.113.2" })).exitCode).toBe(2);

    const back = await run({ step: "dhcp-dns-restore" });
    expect(back.exitCode).toBe(0);
    expect(back.bodies).toEqual([{ operation: "set", params: POOL }]);
    expect(dnsNow()).toEqual(["", ""]);
    // nothing is open any more
    expect((await run({ step: "dhcp-dns-restore" })).exitCode).toBe(2);
    expect((await run({ step: "dhcp-dns", dns1: "203.0.113.2" })).exitCode).toBe(0);
  });

  it("dhcp-dns without --dns2 keeps the current Secondary DNS", async () => {
    Object.assign(fake!.readState(OP_DHCP_GET) as object, { dns2: "203.0.113.1" });
    writeFileSync(
      caps,
      "| DHCP DNS (last recorded) | Primary auto / Secondary 203.0.113.1 | x |\n",
    );
    const r = await run({ step: "dhcp-dns", dns1: "203.0.113.2" });
    expect(r.bodies).toEqual([
      { operation: "set", params: { ...POOL, dns1: "203.0.113.2", dns2: "203.0.113.1" } },
    ]);
  });

  it("answering revert sends the old values back, and there is then nothing to restore", async () => {
    const r = await run({
      step: "dhcp-dns",
      dns1: "203.0.113.2",
      ask: async (q) => (q.startsWith("keep") ? "revert" : ""),
    });
    expect(r.exitCode).toBe(0);
    expect(record(r).decision).toBe("reverted");
    expect(dnsNow()).toEqual(["", ""]);
    expect(fake!.stats.writes).toBe(2);
    expect((await run({ step: "dhcp-dns-restore" })).exitCode).toBe(2);
  });

  it("dhcp-dns-restore refuses when the DNS is no longer what the kept change set", async () => {
    expect((await run({ step: "dhcp-dns", dns1: "203.0.113.2" })).exitCode).toBe(0);
    Object.assign(fake!.readState(OP_DHCP_GET) as object, { dns1: "8.8.4.4" });
    const r = await run({ step: "dhcp-dns-restore" });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/changed since; ask the user why/);
    expect(fake!.stats.writes).toBe(1);
  });

  it("a write that does not stick ends STOPPED, reverts what it can and really stops the gate", async () => {
    fake!.set({ writesStick: false });
    const r = await run({ step: "dhcp-dns", dns1: "203.0.113.2" });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/STOPPED/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect(lines.join("\n")).toMatch(/session released/);
  });

  it("lan-ip-writeback goes through the gate; a session that is not aimed at the Deco's LAN address ends STOPPED with the stop set", async () => {
    // The fake answers on 127.0.0.1 but reports the LAN address 192.168.68.1: the gate refuses a
    // LAN IP write its session could not follow (gate/jobs.ts), before anything is sent.
    const r = await run({ step: "lan-ip-writeback", confirm: "lan-ip" });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/LAN_IP_SET refused: the session cannot follow/);
    expect(fake!.stats.writes).toBe(0);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });
});

describe("live:dhcp dhcp-dns guards", () => {
  it("refuses when the Deco's DNS differs from the recorded one, or no row is recorded", async () => {
    Object.assign(fake!.readState(OP_DHCP_GET) as object, { dns1: "8.8.4.4" });
    expect((await run({ step: "dhcp-dns", dns1: "203.0.113.2" })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/last recorded.*ask why/s);
    writeFileSync(caps, "| Fact | Value |\n");
    expect((await run({ step: "dhcp-dns", dns1: "203.0.113.2" })).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
  });

  it("refuses LAN, Deco, private, loopback, link-local, multicast and broadcast servers", async () => {
    for (const dns1 of [
      "192.168.68.1",
      "192.168.68.77",
      "10.0.0.1",
      "127.0.0.1",
      "169.254.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "172.16.0.9",
    ]) {
      expect((await run({ step: "dhcp-dns", dns1 })).exitCode, dns1).toBe(1);
    }
    expect(
      (await run({ step: "dhcp-dns", dns1: "203.0.113.2", dns2: "192.168.68.9" })).exitCode,
    ).toBe(1);
    expect(fake!.stats.writes).toBe(0);
  });

  it("refuses a DNS server the Deco does not already use upstream", async () => {
    for (const over of [{ dns1: "1.1.1.1" }, { dns1: "203.0.113.2", dns2: "8.8.8.8" }]) {
      expect((await run({ step: "dhcp-dns", ...over })).exitCode, JSON.stringify(over)).toBe(1);
    }
    expect(lines.join("\n")).toMatch(/not one of the DNS servers the Deco itself uses/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("prints the worst outcome before it sends", async () => {
    await run({ step: "dhcp-dns", dns1: "203.0.113.2" });
    const text = lines.join("\n");
    expect(
      text.indexOf("Worst outcome: devices that reconnect during the test use 203.0.113.2"),
    ).toBeGreaterThan(-1);
    expect(text.indexOf("Worst outcome")).toBeLessThan(text.indexOf("will send DHCP_SET"));
  });

  it("recordedDns and isPublicUnicast", () => {
    expect(recordedDns(CAPS)).toEqual({ dns1: "", dns2: "" });
    expect(
      recordedDns("| DHCP DNS (last recorded) | Primary 1.1.1.1 / Secondary 9.9.9.9 | x |"),
    ).toEqual({ dns1: "1.1.1.1", dns2: "9.9.9.9" });
    expect(recordedDns("nothing")).toBeUndefined();
    expect(isPublicUnicast("203.0.113.2")).toBe(true);
    expect(isPublicUnicast("100.64.0.1")).toBe(false);
    expect(isPublicUnicast("172.32.0.1")).toBe(true);
  });
});

describe("live:dhcp late-apply check", () => {
  it("never asks Keep before the wait after the send has passed", async () => {
    let askedAt = 0;
    const t0 = Date.now();
    const r = await run({
      step: "dhcp-dns",
      dns1: "203.0.113.2",
      ask: async () => {
        askedAt = Date.now();
        return "keep";
      },
    });
    expect(r.exitCode).toBe(0);
    expect(askedAt - t0).toBeGreaterThanOrEqual(120);
    // the control port never closes on the fake: the lock ends at lockNeverClosedCutoffMs (60 ms),
    // far before the late-apply check, yet the step reaches Keep rather than a forced revert
    expect(record(r).decision).toBe("kept");
    expect(lines.join("\n")).not.toMatch(/Less than the usual Keep window/);
    expect(lines.join("\n")).toMatch(/After \(0 s after the send\)/);
  });

  it("a Keep window too short for the check is never kept unchecked", async () => {
    const back = overrideLimits({ lanRollbackConfirmMs: 100 });
    try {
      const r = await run({ step: "dhcp-dns", dns1: "203.0.113.2" });
      expect(record(r).decision).not.toBe("kept");
      expect(dnsNow()).toEqual(["", ""]);
    } finally {
      back();
    }
  });

  it("a change that shows only after the first read is caught by the late check and reverted", async () => {
    let armed = false;
    const r = await run({
      step: "dhcp-dns",
      dns1: "203.0.113.2",
      print: (line) => {
        lines.push(line);
        if (line.startsWith("After: ") && !armed) {
          armed = true;
          Object.assign(fake!.readState(0x40c0) as object, {
            reservation_list: [{ mac: "AA-BB-CC-DD-EE-FF", ip: "192.168.68.150" }],
          });
        }
      },
    });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/cannot restore those lists/);
    expect(record(r).decision).toBe("reverted");
  });
});

describe("live:dhcp list changes force a revert", () => {
  it("a reservation list that moves after the write is never kept: reverted at once, stopped", async () => {
    let armed = false;
    const r = await run({
      step: "dhcp-dns",
      dns1: "203.0.113.2",
      print: (line) => {
        lines.push(line);
        if (/^job \d+: done/.test(line) && !armed) {
          armed = true;
          Object.assign(fake!.readState(0x40c0) as object, {
            reservation_list: [{ mac: "AA-BB-CC-DD-EE-FF", ip: "192.168.68.150" }],
          });
        }
      },
    });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/cannot restore those lists/);
    expect(record(r).decision).toBe("reverted");
    expect(dnsNow()).toEqual(["", ""]);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect(JSON.stringify(record(r))).not.toMatch(/AA-BB/);
  });

  it("lan-ip-writeback says it runs last, before it sends", async () => {
    await run({ step: "lan-ip-writeback", confirm: "lan-ip", yes: false, dryRun: true });
    expect(lines.join("\n")).toMatch(/runs last/);
  });
});
