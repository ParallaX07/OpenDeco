// scripts/live/ipv6-writeback.ts: the body builder (pure) and the whole script
// against the fake Deco. The script only runs live; here it gets an injected
// env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  buildWritebackBody,
  dryRunFromFile,
  runIpv6Writeback,
} from "../../../scripts/live/ipv6-writeback.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { auditRepo } from "../repos/auditRepo.ts";
import { policyRepo } from "../gate/policy.ts";
import { overrideLimits } from "../testing/limits.ts";
import { FIXTURES_DIR, loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const OP_IPV6_GET = 0x4006;
const LIVE = parseEnv({ DECO_MODE: "live" });
const OFF_BODY = { operation: "set", params: { enable_ipv6: false } };

// docs/protocol/ipv6.md "IPv6 on (expected, app-derived)": PPPoE + Sync IPv4 Account.
const ON_READ = {
  enable_ipv6: true,
  wan_version: 1,
  wan: {
    dial_type: "pppoev6",
    get_addr_type: "auto",
    enable_prefix_delegation: true,
    enable_auto_dns: true,
    enable_share_ipv4: true,
    ip_info: { ip: "2a02:1234:abcd::1" },
  },
  lan: { assigned_type: "slaac", ip: "2a02:1234:abcd:1::1", prefix: "64" },
};

describe("buildWritebackBody", () => {
  it("off: exactly the X60-verified body", () => {
    expect(buildWritebackBody({ enable_ipv6: false })).toEqual({
      ok: true,
      kind: "off",
      body: OFF_BODY,
    });
  });

  it("on: a fresh per-type body, never the read-only keys", () => {
    const r = buildWritebackBody(ON_READ);
    expect(r).toEqual({
      ok: true,
      kind: "on",
      body: {
        operation: "set",
        params: {
          enable_ipv6: true,
          wan: {
            dial_type: "pppoev6",
            enable_auto_dns: true,
            get_addr_type: "auto",
            enable_prefix_delegation: true,
            enable_share_ipv4: true,
          },
          lan: { assigned_type: "slaac" },
        },
      },
    });
    const text = JSON.stringify(r);
    for (const bad of ["wan_version", "ip_info", 'prefix"', "2a02"])
      expect(text).not.toContain(bad);
  });

  it("refuses shapes that never ran on the M4: dynamic_ipv6, manual DNS, bridge", () => {
    const dyn = (wan: object) => ({
      enable_ipv6: true,
      wan_version: 1,
      wan,
      lan: { assigned_type: "dhcpv6" },
    });
    expect(
      buildWritebackBody(
        dyn({
          dial_type: "dynamic_ipv6",
          get_addr_type: "stateful",
          enable_auto_dns: false,
          ip_info: { ip: "2001:db8::1", dns1: "2001:db8::53" },
        }),
      ).ok,
    ).toBe(false);
    expect(buildWritebackBody(dyn({ dial_type: "bridge" })).ok).toBe(false);
  });

  it("builds the one-request on body from the M4's own on-read (no wan_version, lan present)", () => {
    const read = JSON.parse(
      readFileSync(join(FIXTURES_DIR, "0x4006_IPV6_GET.json"), "utf8"),
    ) as unknown;
    expect(buildWritebackBody(read)).toEqual({
      ok: true,
      kind: "on",
      body: {
        operation: "set",
        params: {
          enable_ipv6: true,
          wan: {
            dial_type: "pppoev6",
            enable_auto_dns: true,
            get_addr_type: "auto",
            enable_prefix_delegation: true,
            enable_share_ipv4: true,
          },
          lan: { assigned_type: "slaac" },
        },
      },
    });
  });

  it.each([
    ["unknown top-level key", { ...ON_READ, extra: 1 }],
    ["unknown wan key", { ...ON_READ, wan: { ...ON_READ.wan, tunnel_mtu: 1280 } }],
    ["unknown lan key", { ...ON_READ, lan: { ...ON_READ.lan, mtu: 1500 } }],
    ["unknown dial type", { ...ON_READ, wan: { ...ON_READ.wan, dial_type: "static" } }],
    ["unknown assigned type", { ...ON_READ, lan: { assigned_type: "weird" } }],
    ["off with extra keys", { enable_ipv6: false, wan: {} }],
    ["older firmware", { ...ON_READ, wan_version: 0 }],
    ["wan_version absent and no lan", { ...ON_READ, wan_version: undefined, lan: undefined }],
    ["pppoev6 without sync", { ...ON_READ, wan: { ...ON_READ.wan, enable_share_ipv4: false } }],
    [
      "credentials present",
      {
        ...ON_READ,
        wan: { ...ON_READ.wan, enable_share_ipv4: false, user_info: { username: "a" } },
      },
    ],
    ["no wan", { enable_ipv6: true }],
    ["not an object", "nope"],
    ["enable_ipv6 not boolean", { enable_ipv6: "yes" }],
  ])("refuses: %s", (_name, read) => {
    expect(buildWritebackBody(read).ok).toBe(false);
  });
});

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

beforeEach(() => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-ipv6-"));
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

// Defaults to IPv6 off (the X60-verified write-back case); the shipped fixture
// is the test M4's on-read.
async function start(ipv6: unknown = { enable_ipv6: false }) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  reads.set(OP_IPV6_GET, ipv6);
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp } });
}

const run = (
  over: {
    yes?: boolean;
    ask?: () => Promise<string>;
    link?: string;
    dryRun?: boolean;
    confirm?: string;
    // The Keep / Revert answer; `none` never answers (the gate's timer decides).
    keep?: "keep" | "revert" | "none";
    // DNS from this host; a function answers per check (e.g. back after the revert).
    dnsOk?: boolean | (() => boolean);
  } = {},
) =>
  runIpv6Writeback({
    env: LIVE,
    panelRunning: async () => false,
    db: t.db,
    yes: over.yes ?? true,
    confirm: "confirm" in over ? over.confirm : "ipv6",
    dryRun: over.dryRun,
    link: "link" in over ? over.link : "ethernet",
    ask: (q, signal) => {
      if (q.startsWith("keep")) {
        if (over.keep === "none") {
          return new Promise<string>((_, no) => signal?.addEventListener("abort", () => no()));
        }
        return Promise.resolve(over.keep ?? "keep");
      }
      return over.ask ? over.ask() : Promise.resolve("");
    },
    probe: {
      ping: async () => "reply",
      resolve: async () => (typeof over.dnsOk === "function" ? over.dnsOk() : (over.dnsOk ?? true)),
    },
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
  });

describe("live:ipv6-writeback (against the fake Deco)", () => {
  it("off: the fixture is {enable_ipv6:false}; sends exactly the X60 body, verifies, records", async () => {
    await start();
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.body).toEqual(OFF_BODY);
    expect(fake!.stats.writes).toBe(1);
    const audit = auditRepo.list(t.db, { limit: 5 });
    expect(audit.find((a) => a.result === "done")).toMatchObject({
      before: { enable_ipv6: false },
    });
    const saved = JSON.parse(readFileSync(result.file!, "utf8"));
    expect(saved).toMatchObject({ kind: "off", jobState: "done", sent: OFF_BODY });
    await expect.poll(() => fake!.openConnections()).toBe(0);
  });

  it("on: sends the built body only; addresses are redacted in the saved file", async () => {
    await start(ON_READ);
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(JSON.stringify(result.body)).not.toContain("2a02");
    const text = readFileSync(result.file!, "utf8");
    expect(text).not.toContain("2a02:1234");
    expect(lines.join("\n")).not.toContain("2a02:1234");
  });

  it("an unmappable read sends nothing", async () => {
    await start({ ...ON_READ, surprise: true });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/cannot be mapped/);
  });

  it("refuses without --link ethernet (wifi too) and when writes are stopped", async () => {
    await start();
    expect((await run({ link: undefined })).exitCode).toBe(2);
    expect((await run({ link: "wifi" })).exitCode).toBe(2);
    policyRepo.stop(t.db, { reason: "test", jobId: 1, at: 1 });
    expect((await run()).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.connections).toBe(0);
  });

  it("a missing --confirm sends nothing and never logs in; a wrong one is refused by the gate", async () => {
    await start();
    const missing = await run({ confirm: undefined });
    expect(missing.exitCode).toBe(2);
    expect(fake!.stats.connections).toBe(0);
    const wrong = await run({ confirm: "yes" });
    expect(wrong.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/unconfirmed/);
  });

  it("a prompt answer that is not the --confirm word sends nothing", async () => {
    await start();
    const result = await run({ yes: false, ask: async () => "yes" });
    expect(result.exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("the right typed word sends it", async () => {
    await start();
    const result = await run({ yes: false, ask: async () => "ipv6" });
    expect(result.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(1);
  });

  it("Keep keeps: one job, watched and kept", async () => {
    await start(ON_READ);
    const result = await run({ keep: "keep" });
    expect(result.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(1);
    expect(JSON.parse(readFileSync(result.file!, "utf8")).decision).toMatchObject({
      state: "kept",
    });
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("Revert sends the saved state back (the same body: nothing changed)", async () => {
    await start(ON_READ);
    const result = await run({ keep: "revert" });
    expect(result.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    expect(JSON.parse(readFileSync(result.file!, "utf8")).decision).toMatchObject({
      state: "reverted",
      reason: "user",
    });
  });

  it("a failed connectivity check reverts on its own; the line is back, so REVERTED, exit 1", async () => {
    await start(ON_READ);
    // DNS fails until the revert has been sent (the second write).
    const result = await run({ keep: "none", dnsOk: () => fake!.stats.writes >= 2 });
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(2);
    expect(JSON.parse(readFileSync(result.file!, "utf8")).decision).toMatchObject({
      state: "reverted",
      reason: "check_failed",
    });
    expect(lines.join("\n")).toMatch(/REVERTED/);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
  });

  it("a revert that leaves the line down stops writes, and REVERTED is not claimed", async () => {
    await start(ON_READ);
    const result = await run({ keep: "none", dnsOk: false });
    expect(result.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(2);
    expect(policyRepo.stopped(t.db)?.reason).toMatch(/the line is not back after the revert/);
    expect(lines.join("\n")).not.toMatch(/REVERTED/);
    expect(lines.join("\n")).toMatch(/STOPPED: writes were stopped during the run/);
  });

  it("no answer by the deadline reverts (timeout)", async () => {
    await start(ON_READ);
    const result = await run({ keep: "none" });
    expect(result.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    expect(JSON.parse(readFileSync(result.file!, "utf8")).decision).toMatchObject({
      state: "reverted",
      reason: "timeout",
    });
  });

  it("a STOPPED run that sent a write really stops the gate, with the last job id", async () => {
    await start(ON_READ);
    fake!.set({ rejectOpcodes: { 0x4007: 1 } }); // the Deco refuses the write: the job fails
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/STOPPED/);
    expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: 1 });
  });

  it("--dry-run reads once and writes nothing", async () => {
    await start();
    const result = await run({ dryRun: true, link: undefined });
    expect(result.exitCode).toBe(0);
    expect(result.body).toEqual(OFF_BODY);
    expect(fake!.stats.writes).toBe(0);
  });

  it("--from is a pure offline dry run", () => {
    const file = join(out, "read.json");
    writeFileSync(file, JSON.stringify({ enable_ipv6: false }));
    const printed: string[] = [];
    expect(dryRunFromFile(file, (l) => printed.push(l))).toMatchObject({
      exitCode: 0,
      body: OFF_BODY,
    });
    writeFileSync(file, JSON.stringify({ enable_ipv6: false, x: 1 }));
    expect(dryRunFromFile(file, () => undefined).exitCode).toBe(2);
  });
});
