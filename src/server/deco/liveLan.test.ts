// scripts/live/lan.ts against the fake Deco: a live-only script, so it gets an injected env, a
// temp "live" DB and a session pointed at the fake. Every run sends at most one write.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { recordedSwitch, runLan } from "../../../scripts/live/lan.ts";
import { policyRepo } from "../gate/policy.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { overrideLimits } from "../testing/limits.ts";
import { startFakeDeco, type FakeDeco, type FakeDecoOptions } from "./fake/index.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
const IP = "192.168.68.30"; // in the LAN, outside the DHCP pool (.100-.250), in no list
const GATEWAY = "192.168.68.60";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const host = () => ({ macs: new Set<string>(), ips: new Set(["192.168.68.50"]) });

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let caps: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

const capabilities = (upnp: string, sip = "on") =>
  `| Fact | Value | Source |\n|---|---|---|\n| UPNP state (last recorded) | ${upnp} | x |\n| SIP ALG state (last recorded) | ${sip} | x |\n`;

beforeEach(() => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-lan-"));
  caps = join(out, "router-state.md");
  writeFileSync(caps, capabilities("on"));
  lines = [];
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lanReadbackSettleMs: 5,
    lanLateApplyWaitMs: 200,
    lanLateWatchGapMs: 20,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 100,
    lockNeverClosedCutoffMs: 30,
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

async function start(opts: Pick<FakeDecoOptions, "behavior"> = {}) {
  const base = loadFixtures();
  // The fixtures' redacted WAN addresses sit in 203.0.113.0/24, the net the route step uses: move
  // them to another documentation net, as a real line's addresses would be elsewhere.
  const reads = new Map(
    [...base.reads].map(([op, v]) => [
      op,
      JSON.parse(JSON.stringify(v).replaceAll("203.0.113.", "198.51.100.")) as unknown,
    ]),
  );
  fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp }, ...opts });
}

const run = (over: Partial<Parameters<typeof runLan>[0]> = {}) =>
  runLan({
    env: LIVE,
    panelRunning: async () => false,
    db: t.db,
    step: "upnp-writeback",
    yes: true,
    outDir: join(out, "lan-verify"),
    stateFile: caps,
    host,
    print: (line) => lines.push(line),
    makeSession: () => {
      const f = fake!;
      const session = new DecoSession({
        db: t.db,
        config: { host: f.host, email: f.email, password: f.password },
        discover: (h) => discover(h, { port: f.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      return session;
    },
    ...over,
  });
const record = (r: { file: string | null }) => JSON.parse(readFileSync(r.file!, "utf8"));

describe("live:lan arguments (nothing is read or sent)", () => {
  it("refuses an unknown step, a missing or stray --ip/--gateway, a bad address and a run without --yes", async () => {
    await start();
    for (const over of [
      { step: "ddns-off" },
      { step: "pf-add" },
      { step: "pf-add", ip: "not-an-ip" },
      { step: "upnp-flip", ip: IP },
      { step: "route-add" },
      { step: "pf-remove", gateway: GATEWAY },
      { step: "upnp-flip", yes: false },
    ]) {
      expect((await run(over)).exitCode, JSON.stringify(over)).toBe(2);
    }
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.logins).toBe(0);
  });

  it("refuses without DECO_MODE=live and while writes are stopped", async () => {
    await start();
    expect((await run({ env: parseEnv({}) })).exitCode).toBe(2);
    policyRepo.stop(t.db, { reason: "x", jobId: 1, at: 1 });
    expect((await run()).exitCode).toBe(2);
    expect(fake!.stats.logins).toBe(0);
  });
});

describe("live:lan switches", () => {
  it("--dry-run logs in once, prints the exact body and sends nothing", async () => {
    await start();
    const r = await run({ step: "upnp-flip", yes: false, dryRun: true });
    expect(r).toMatchObject({ exitCode: 0, file: null });
    expect(r.bodies).toEqual([{ operation: "set", params: { enable: false } }]);
    expect(lines.join("\n")).toMatch(/will send UPNP_SET \(0x424b\)/);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.logins).toBe(1);
    expect(readdirSync(out)).not.toContain("lan-verify");
  });

  it("writeback sends the current value; flip then restore put it back", async () => {
    await start();
    const wb = await run({ step: "upnp-writeback" });
    expect(wb.exitCode).toBe(0);
    expect(wb.bodies).toEqual([{ operation: "set", params: { enable: true } }]);
    expect(record(wb)).toMatchObject({ step: "upnp-writeback", job: { state: "done" } });
    expect(record(wb).startedAtUtc).toMatch(/Z$/);

    const flip = await run({ step: "upnp-flip" });
    expect(flip.exitCode).toBe(0);
    expect(flip.bodies).toEqual([{ operation: "set", params: { enable: false } }]);
    expect(record(flip)).toMatchObject({ before: true, set: false, after: false });

    const back = await run({ step: "upnp-restore" });
    expect(back.exitCode).toBe(0);
    expect(back.bodies).toEqual([{ operation: "set", params: { enable: true } }]);
    // the restore has run: a second one has nothing to undo
    expect((await run({ step: "upnp-restore" })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(3);
  });

  it("sip-alg uses its own opcode", async () => {
    await start();
    const flip = await run({ step: "sip-flip" });
    expect(flip.exitCode).toBe(0);
    expect(flip.bodies).toEqual([{ operation: "set", params: { enable: false } }]);
    expect(fake!.stats.requests[0x421e]).toBe(1);
    expect(fake!.stats.requests[0x424b]).toBeUndefined();
  });

  it("a flip refuses when the Deco differs from the last recorded value, or none is recorded", async () => {
    await start();
    writeFileSync(caps, capabilities("off"));
    const differs = await run({ step: "upnp-flip" });
    expect(differs.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/recorded off.*ask why before flipping/s);
    writeFileSync(caps, "| Fact | Value |\n");
    expect((await run({ step: "upnp-flip" })).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    // nothing was queued, so no stop was set
    expect(policyRepo.stopped(t.db)).toBeFalsy();
  });

  it("a flip refuses when the router state file is missing", async () => {
    await start();
    const r = await run({ step: "upnp-flip", stateFile: join(out, "no-such-file.md") });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/router-state\.example\.md/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a restore refuses when the value is no longer the one the flip set", async () => {
    await start();
    expect((await run({ step: "upnp-flip" })).exitCode).toBe(0);
    // the user turned it back on by hand
    (fake!.readState(0x424a) as { enable: boolean }).enable = true;
    const r = await run({ step: "upnp-restore" });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/changed since; ask the user why/);
    expect(fake!.stats.writes).toBe(1);
  });

  it("a write that does not stick ends STOPPED and really stops the gate", async () => {
    await start({ behavior: { writesStick: false } });
    const r = await run({ step: "upnp-flip" });
    expect(r.exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/STOPPED/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect(lines.join("\n")).toMatch(/session released/);
  });
});

describe("live:lan port forwarding", () => {
  it("add, edit (name only), remove and the empty-list check, by the recorded id", async () => {
    await start();
    const add = await run({ step: "pf-add", ip: IP });
    expect(add.exitCode).toBe(0);
    expect(add.bodies).toEqual([
      {
        operation: "add",
        params: {
          service_type: "custom",
          service_name: b64("deco-panel-test"),
          external_port: "40999",
          internal_ip: IP,
          internal_port: "40999",
          protocol: "tcp",
        },
      },
    ]);
    expect(record(add)).toMatchObject({ ruleId: "1", ip: IP, job: { state: "done" } });
    // a second add before the remove is refused
    expect((await run({ step: "pf-add", ip: IP })).exitCode).toBe(2);
    expect((await run({ step: "pf-restore-check" })).exitCode).toBe(1);

    const edit = await run({ step: "pf-edit" });
    expect(edit.exitCode).toBe(0);
    const p = (edit.bodies[0] as { operation: string; params: Record<string, unknown> }).params;
    expect(edit.bodies[0]).toMatchObject({ operation: "edit" });
    expect(p).toMatchObject({
      port_forwarding_id: "1",
      service_name: b64("deco-panel-test2"),
      external_port: "40999",
      internal_ip: IP,
      protocol: "tcp",
    });
    // the same name again: the rule no longer looks like a pf-edit target
    expect((await run({ step: "pf-edit" })).exitCode).toBe(1);

    const remove = await run({ step: "pf-remove" });
    expect(remove.exitCode).toBe(0);
    expect(remove.bodies).toEqual([{ operation: "delete", params: { port_forwarding_id: "1" } }]);
    const check = await run({ step: "pf-restore-check" });
    expect(check.exitCode).toBe(0);
    expect(lines.join("\n")).toMatch(/back to how it was/);
    // nothing recorded is open any more
    expect((await run({ step: "pf-remove" })).exitCode).toBe(2);
  });

  it("refuses an address that is outside the LAN, a Deco, in the DHCP pool, listed, or leased, before any write", async () => {
    await start();
    for (const ip of [
      "10.0.0.5",
      "192.168.68.1",
      "192.168.68.100",
      "192.168.68.200",
      "192.168.68.50",
    ]) {
      const r = await run({ step: "pf-add", ip });
      expect(r.exitCode, ip).toBe(1);
    }
    expect(fake!.stats.writes).toBe(0);
  });

  it("never edits or removes a rule that no longer looks like ours", async () => {
    await start();
    expect((await run({ step: "pf-add", ip: IP })).exitCode).toBe(0);
    // the user replaced it under the same id
    Object.assign(fake!.readState(0x40b0) as object, {
      port_forwarding_list: [
        {
          port_forwarding_id: "1",
          service_type: "custom",
          service_name: b64("my web server"),
          protocol: "tcp",
          external_port: "443",
          internal_ip: IP,
          internal_port: "443",
        },
      ],
    });
    const writes = fake!.stats.writes;
    expect((await run({ step: "pf-remove" })).exitCode).toBe(1);
    expect((await run({ step: "pf-edit" })).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(writes);
  });
});

describe("live:lan static routing", () => {
  it("add records the id and how the name reads back; edit changes only the name; remove", async () => {
    await start();
    const add = await run({ step: "route-add", gateway: GATEWAY });
    expect(add.exitCode, lines.join("\n")).toBe(0);
    expect(add.bodies).toEqual([
      {
        operation: "add",
        params: {
          enable: true,
          name: "deco-panel-test",
          ip: "203.0.113.0",
          mask: "255.255.255.0",
          gateway: GATEWAY,
          interface: "lan",
        },
      },
    ]);
    expect(record(add)).toMatchObject({ routeId: "1", nameReadsBack: "plain", gateway: GATEWAY });
    expect(lines.join("\n")).toMatch(/reads back plain/);

    const edit = await run({ step: "route-edit" });
    expect(edit.exitCode).toBe(0);
    expect(edit.bodies[0]).toMatchObject({
      operation: "edit",
      params: { id: "1", name: "deco-panel-test2", ip: "203.0.113.0", gateway: GATEWAY },
    });

    const remove = await run({ step: "route-remove" });
    expect(remove.exitCode).toBe(0);
    expect(remove.bodies).toEqual([
      { operation: "remove", params: { route_static_id_list: ["1"] } },
    ]);
    expect((await run({ step: "route-remove" })).exitCode).toBe(2);
  });

  it("refuses a gateway that is a Deco, this computer or the LAN IP", async () => {
    await start();
    for (const gateway of ["192.168.68.1", "192.168.68.50", "10.1.1.1"]) {
      expect((await run({ step: "route-add", gateway })).exitCode, gateway).toBe(1);
    }
    expect(fake!.stats.writes).toBe(0);
  });
});

describe("recordedSwitch", () => {
  it("reads the on/off cell of the named row and nothing else", () => {
    const md = capabilities("off", "on");
    expect(recordedSwitch(md, "UPNP state")).toBe(false);
    expect(recordedSwitch(md, "SIP ALG state")).toBe(true);
    expect(recordedSwitch(md, "DDNS state")).toBeUndefined();
  });
  it("docs/router-state.example.md has both rows", () => {
    const real = readFileSync(
      join(import.meta.dirname, "../../../docs/router-state.example.md"),
      "utf8",
    );
    expect(recordedSwitch(real, "UPNP state")).toBeTypeOf("boolean");
    expect(recordedSwitch(real, "SIP ALG state")).toBeTypeOf("boolean");
  });
});

describe("live:lan pf-add fails closed", () => {
  it("refuses when the DHCP pool cannot be read", async () => {
    await start({ behavior: { absentOpcodes: [0x4213] } });
    expect((await run({ step: "pf-add", ip: IP })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/DHCP pool could not be read/);
    expect(fake!.stats.writes).toBe(0);
  });
});
