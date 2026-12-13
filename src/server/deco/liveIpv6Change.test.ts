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
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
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
async function start(ipv6: unknown = ON) {
  const base = loadFixtures();
  const reads = new Map(base.reads);
  reads.set(OP_IPV6_GET, ipv6);
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp } });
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
});
