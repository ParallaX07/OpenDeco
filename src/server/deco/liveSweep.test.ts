// scripts/live/sweep.ts end to end against the fake Deco. The script itself only runs live
// (DECO_MODE=live); here it gets an injected env and a session pointed at the fake.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { Redactor } from "../../../scripts/fixtures/redact.ts";
import { LOCK_MESSAGE } from "../../../scripts/live/snapshot.ts";
import { SWEEP_READS, runSweep, type SweepDeps } from "../../../scripts/live/sweep.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { overrideLimits } from "../testing/limits.ts";
import { denyReason } from "./denylist.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { createLivePort } from "./port.ts";
import { EXPECTED_FIRMWARE } from "./registry.ts";
import { DecoSession, type SessionDeps } from "./session.ts";
import { discover } from "./tdp.ts";
import { Transport } from "./transport.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
const OP_ALLOC = 1;
const OP_DEVICES = 0x400f; // the session's firmware check on connect
const OP_MESSAGES = 0x4028;
const OP_WEBSITES = 0x403a;
const ALL = ["MESSAGE_LIST_GET", "DEFAULT_WEBSITE_APP_GET"];

// A reply stuffed with everything the strict redactor must not let through.
const PRIVATE = {
  name: Buffer.from("Example home VPN").toString("base64"),
  type: "openvpn",
  private_key: "cGsta2V5LXZhbHVl",
  public_key: "cHViLWtleS12YWx1ZQ==",
  ipsec: { pre_shared_key: "psk-value-123" },
  certificate: { value: "MIIB-cert-body" },
  client_ip: "10.8.0.0",
  account_list: [{ username: "realuser", password: "hunter2hunter2" }],
  client_list: [{ name: Buffer.from("Kid iPad").toString("base64"), mac: "AA-BB-CC-11-22-33" }],
  "AA-BB-CC-44-55-66": { website: "private-site.example.org" },
  msg: "Kid iPad (AA-BB-CC-11-22-33) joined",
  sender: "owner@mail.example.org",
  wan: "49.12.7.99",
  security_alert_content: { client: "Nadia phone" },
  custom_info: Buffer.from("flat 4B router").toString("base64"),
  allowed_client_ips: "10.9.8.7/32, fd12:3456::9,2a02:908:1:2::5/128",
  "Grandma laptop": { enable: "on" },
};
const LEAKS = [
  "Example home",
  PRIVATE.name,
  "cGsta2V5",
  "cHViLWtle",
  "psk-value",
  "MIIB",
  "10.8.0",
  "realuser",
  "hunter2",
  "Kid iPad",
  PRIVATE.client_list[0]!.name,
  "AA-BB",
  "private-site",
  "owner@",
  "49.12.7.99",
  "Nadia",
  PRIVATE.custom_info,
  "10.9.8",
  "fd12:3456",
  "2a02:908",
  "Grandma",
];

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
let sent: { opcode: number; body?: Record<string, unknown>; timeoutMs?: number }[];

beforeEach(async () => {
  const fixtures = loadFixtures();
  const reads = new Map(fixtures.reads);
  for (const e of SWEEP_READS)
    reads.set(e.opcode, e.opcode === OP_MESSAGES ? PRIVATE : { enable: true });
  fake = await startFakeDeco({ fixtures: { reads, tdp: fixtures.tdp } });
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-sweep-"));
  lines = [];
  sent = [];
  restoreLimits = overrideLimits({ minRequestGapMs: 0, lockedPortProbeGapMs: 0 });
});
afterEach(async () => {
  restoreLimits();
  await fake.stop();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

// A session on the fake that records every request body it hands the transport.
const session = (extra: Partial<SessionDeps> = {}, password = fake.password) =>
  new DecoSession({
    ...extra,
    db: t.db,
    config: { host: fake.host, email: fake.email, password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
    connect: async (opts) => {
      const link = await Transport.connect(opts);
      const request = link.request.bind(link);
      link.request = (opcode, body, timeoutMs) => {
        sent.push({ opcode, body, timeoutMs });
        return request(opcode, body, timeoutMs);
      };
      return link;
    },
  });

const run = (over: Partial<SweepDeps> = {}) =>
  runSweep({
    env: LIVE,
    db: t.db,
    outRoot: out,
    print: (line) => lines.push(line),
    makeSession: (extra) => session(extra),
    only: ALL,
    panelRunning: async () => false,
    ...over,
  });

const exported = (dir: string) =>
  readdirSync(dir)
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");

describe("live:sweep (against the fake Deco)", () => {
  it("lists neither the list removal nor the optimization scan, and nothing denied", () => {
    const opcodes = SWEEP_READS.map((e) => e.opcode);
    expect(opcodes).not.toContain(0x4090);
    expect(opcodes).not.toContain(0x424f);
    for (const e of SWEEP_READS) expect(denyReason(e.opcode), e.name).toBeNull();
  });

  it("sends each named read once with its fixed body over one login, and no write", async () => {
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.rows.map((r) => [r.opcode, r.outcome])).toEqual([
      ["0x4028", "answered"],
      ["0x403a", "answered"],
    ]);
    expect(fake.stats).toMatchObject({ connections: 1, logins: 1, writes: 0 });
    const allowed = new Set([OP_MESSAGES, OP_WEBSITES, OP_ALLOC, OP_DEVICES]);
    for (const op of Object.keys(fake.stats.requests)) expect(allowed.has(Number(op))).toBe(true);
    // the firmware check comes before any unverified read
    expect(sent.map((s) => s.opcode)).toEqual([OP_DEVICES, OP_DEVICES, OP_MESSAGES, OP_WEBSITES]);
    expect(sent[2]!.body).toBeUndefined();
    expect(sent[3]!.body).toEqual({
      config_version: expect.any(Number),
      params: { version: 4390, start_index: 0, version_list: [4390, 1176] },
    });
    expect(lines).toContain(`firmware: ${EXPECTED_FIRMWARE}`);
    expect(JSON.parse(readFileSync(join(result.dir!, "summary.json"), "utf8"))).toMatchObject({
      firmware: EXPECTED_FIRMWARE,
    });
    // one file per request plus the summary
    expect(readdirSync(result.dir!)).toHaveLength(3);
    await expect.poll(() => fake.openConnections()).toBe(0);
    expect(lines.at(-1)).toBe("session released");
  });

  it("refuses while a panel server answers, before any contact with the Deco", async () => {
    const result = await run({ panelRunning: async () => true });
    expect(result.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/panel server is running/);
    expect(fake.stats).toMatchObject({ connections: 0, tdpRequests: 0 });
  });

  it("stops before any unverified read on another firmware", async () => {
    fake.set({ firmware: "1.9.0 Build 20260101 Rel. 1" });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(result.firmware).toBe("1.9.0 Build 20260101 Rel. 1");
    expect(result.stoppedBecause).toMatch(/no unverified read sent/);
    expect(new Set(sent.map((s) => s.opcode))).toEqual(new Set([OP_DEVICES]));
    expect(lines).toContain("firmware: 1.9.0 Build 20260101 Rel. 1");
  });

  it("stops at a timeout and sends nothing after it, though the link stays up", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 0,
      requestTimeoutMs: 300,
    });
    fake.set({ silentOpcodes: [OP_MESSAGES] });
    const result = await run();
    expect(result.exitCode).toBe(1);
    expect(result.stoppedBecause).toMatch(/timed out/);
    expect(result.rows.at(-1)).toMatchObject({ opcode: "0x4028", outcome: "error" });
    expect(sent.at(-1)!.opcode).toBe(OP_MESSAGES);
    expect(fake.stats).toMatchObject({ connections: 1, authAttempts: 1 });
  });

  it("keeps secrets, names, MACs, public addresses and typed text out of files and output", async () => {
    const result = await run({ only: ["MESSAGE_LIST_GET"] });
    const all = `${exported(result.dir!)}\n${lines.join("\n")}`;
    for (const leak of LEAKS) expect(all, leak).not.toContain(leak);
    expect(all).toContain('"type": "openvpn"');
  });

  it("strict redaction is opt-in: the fixture redactor is unchanged", () => {
    expect(new Redactor().redact({ msg: "hello" })).toEqual({ msg: "hello" });
    expect(new Redactor({ strict: true }).redact({ msg: "hello" })).toEqual({ msg: "<text>" });
  });

  it("records an absent and a refused opcode and carries on", async () => {
    fake.set({ absentOpcodes: [OP_MESSAGES], rejectOpcodes: { [OP_WEBSITES]: 1 } });
    const result = await run();
    expect(result.exitCode).toBe(1); // nothing answered
    expect(result.stoppedBecause).toBeNull();
    expect(result.rows).toMatchObject([
      { name: "MESSAGE_LIST_GET", outcome: "absent", errorCode: 12 },
      { name: "DEFAULT_WEBSITE_APP_GET", outcome: "rejected", errorCode: 1 },
    ]);
  });

  it("stops when the link drops, without a second login", async () => {
    const result = await run({
      makeSession: (extra) => {
        const made = session(extra);
        const original = made.read.bind(made);
        let calls = 0;
        made.read = async (opcode, opts) => {
          if (++calls === 3) fake.set({ bye: { reason: 16, on: "request" } });
          return original(opcode, opts);
        };
        return made;
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stoppedBecause).toMatch(/app_holds_session/);
    expect(result.rows).toHaveLength(2); // the third read() is the second sweep read
    expect(fake.stats).toMatchObject({ connections: 1, authAttempts: 1 });
  });

  it("a rejected login prints the lock message and sends nothing", async () => {
    const result = await run({ makeSession: (extra) => session(extra, "wrong") });
    expect(result.exitCode).toBe(1);
    expect(lines).toContain(LOCK_MESSAGE);
    expect(fake.stats.authAttempts).toBe(1);
    expect(sent).toEqual([]);
    expect(result.rows).toEqual([]);
  });

  it("refuses in fake mode and on an unknown --only name, before any connection", async () => {
    const none = () => {
      throw new Error("must not build a session");
    };
    for (const over of [
      { env: parseEnv({ DECO_MODE: "fake" }) },
      { only: ["AUTO_LED_SET"] },
      { only: ["VPN_SERVER_GET"] }, // answered on the test M4 since: no longer a sweep read
      { only: undefined },
    ]) {
      expect((await run({ ...over, makeSession: none })).exitCode).toBe(2);
    }
    expect(fake.stats).toMatchObject({ connections: 0, tdpRequests: 0 });
  });

  it("a session without the sweep's flag (the panel) refuses these reads and sends nothing", async () => {
    const panel = session();
    const port = createLivePort(panel);
    await expect(port.read("MESSAGE_LIST_GET")).rejects.toMatchObject({ reason: "unverified" });
    await expect(panel.read(OP_WEBSITES)).rejects.toMatchObject({ reason: "unverified" });
    expect(fake.stats).toMatchObject({ connections: 0, tdpRequests: 0 });
    await panel.close();
  });
});
