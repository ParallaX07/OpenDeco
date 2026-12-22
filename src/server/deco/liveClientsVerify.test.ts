// scripts/live/clients-verify.ts against the fake Deco: a live-only script, so
// it gets an injected env, a temp "live" DB and a session pointed at the fake.

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  maskMac,
  runClientsVerify,
  SWITCH_LEFT_ON,
  THROWAWAY_MAC,
} from "../../../scripts/live/clients-verify.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { policyRepo } from "../gate/policy.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
// The fixture's offline phone MAC-00000014 is offline index 2 (0, 1 come first).
const HOST = { macs: new Set<string>(), ips: new Set(["192.168.68.2"]) };

let fake: FakeDeco | undefined;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

beforeEach(async () => {
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-cverify-"));
  lines = [];
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 800,
    lockNeverClosedCutoffMs: 80,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    removeReadbackSettleMs: 20,
    isolationReadbackSettleMs: 20,
  });
  fake = await startFakeDeco();
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  await fake?.stop();
  fake = undefined;
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
});

const run = (over: Partial<Parameters<typeof runClientsVerify>[0]> = {}) =>
  runClientsVerify({
    env: LIVE,
    panelRunning: async () => false,
    db: t.db,
    link: "ethernet",
    outDir: out,
    host: () => HOST,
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
const step = (name: string, over: Partial<Parameters<typeof runClientsVerify>[0]> = {}) =>
  run({ step: name, confirm: name, ...over });

const saved = (r: { file: string | null }) => JSON.parse(readFileSync(r.file!, "utf8"));
const shape = async () => {
  const r = await run({ step: "shape" });
  expect(r.exitCode).toBe(0);
  return saved(r) as { offline: { index: number; masked: string }[]; suggestedIp: string };
};
// Offline index of the placeholder MAC ending `tail`.
const indexOf = async (tail: string) =>
  (await shape()).offline.find((o) => o.masked.endsWith(tail))!.index;

describe("live:clients-verify (against the fake Deco)", () => {
  it("shape prints no full MAC, lists offline clients and suggests a free IP", async () => {
    const s = await shape();
    const text =
      lines.join("\n") + readdirSync(out).map((f) => readFileSync(join(out, f), "utf8").length);
    expect(text).not.toMatch(/MAC-0000001\d|MAC-0000002\d/);
    expect(lines.join("\n")).toMatch(/offline clients/);
    expect(s.suggestedIp).toMatch(/^192\.168\.68\./);
    expect(maskMac("AA-BB-CC-DD-EE-FF")).toBe("**-**-**-**-EE-FF");
    // the saved result file has no full MAC either
    const files = readdirSync(out).filter((f) => f.endsWith("-shape.json"));
    expect(readFileSync(join(out, files[0]!), "utf8")).not.toMatch(/MAC-0000001\d/);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.logins).toBe(1);
  });

  it("is a dry run without --confirm", async () => {
    await shape();
    const r = await run({ step: "reservation-add", ip: "192.168.68.240" });
    expect(r.exitCode).toBe(0);
    expect(lines.join("\n")).toMatch(/dry run: nothing was written/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("refuses a wrong --confirm, without --link ethernet, and when writes are stopped", async () => {
    await shape();
    const sent = fake!.stats.connections;
    expect((await step("reservation-add", { ip: "192.168.68.240", confirm: "yes" })).exitCode).toBe(
      2,
    );
    expect((await step("reservation-add", { ip: "192.168.68.240", link: "wifi" })).exitCode).toBe(
      2,
    );
    policyRepo.stop(t.db, { reason: "test", jobId: 1, at: 1 });
    expect((await step("reservation-add", { ip: "192.168.68.240" })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
    expect(fake!.stats.connections).toBe(sent);
  });

  it("refuses an online target and writes nothing", async () => {
    await shape();
    // Hand-edit the map so index 0 points at an online fixture client.
    const fs = await import("node:fs");
    const file = join(out, "targets.local.json");
    const map = JSON.parse(fs.readFileSync(file, "utf8"));
    map[0] = { ...map[0], mac: "MAC-00000013", masked: maskMac("MAC-00000013") };
    fs.writeFileSync(file, JSON.stringify(map));
    for (const s of ["rename", "block"]) {
      const r = await step(s, { target: "0", name: "x" });
      expect(r.exitCode).toBe(1);
    }
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/no longer matches|online/);
  });

  it("refuses reservation steps on any MAC but the throwaway", async () => {
    const r = await step("reservation-add", { ip: "192.168.68.240", mac: "AA-BB-CC-DD-EE-FF" });
    expect(r.exitCode).toBe(2);
    expect(fake!.stats.connections).toBe(0);
    expect((await step("reservation-remove", { mac: "MAC-00000021" })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("reservation add -> edit -> remove round trip on the throwaway MAC", async () => {
    const ip = (await shape()).suggestedIp;
    const add = await step("reservation-add", { ip });
    expect(add.exitCode).toBe(0);
    expect(add.bodies[0]).toEqual({
      operation: "add",
      params: { reservation_list: [{ mac: THROWAWAY_MAC, ip }] },
    });
    const r = saved(add);
    expect(r.job.state).toBe("done");
    expect(r.timing.readAfterAckMs).not.toBeNull();
    expect(JSON.stringify(r.postRead)).toContain("**-**-**-**-00-01");
    expect(JSON.stringify(r.postRead)).not.toContain(THROWAWAY_MAC);

    const other = ip.replace(/\.(\d+)$/, (_, n) => `.${Number(n) - 1}`);
    expect((await step("reservation-edit", { ip: other })).exitCode).toBe(0);
    expect((await step("reservation-remove")).exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(3);
    expect(fake!.stats.logins).toBeLessThanOrEqual(4); // one per run, none retried
  });

  it("rename then restore, on an offline client", async () => {
    const i = await indexOf("0014");
    const rn = await step("rename", { target: String(i), name: "Verify test" });
    expect(rn.exitCode).toBe(0);
    expect(saved(rn).postRead.target.name).toBe("Verify test");
    const back = await step("rename-restore", { target: String(i) });
    expect(back.exitCode).toBe(0);
    expect(saved(back).postRead.target.name).toBe("Device-6");
  });

  it("block then unblock, on an offline client", async () => {
    const i = await indexOf("0014");
    const b = await step("block", { target: String(i) });
    expect(b.exitCode).toBe(0);
    expect(saved(b).postRead.targetBlocked).toBe(true);
    const u = await step("unblock", { target: String(i) });
    expect(u.exitCode).toBe(0);
    expect(saved(u).postRead.targetBlocked).toBe(false);
  });

  it("type is sent only by this script, then restored", async () => {
    const i = await indexOf("0014");
    const ty = await step("type", { target: String(i), type: "pc" });
    expect(ty.exitCode).toBe(0);
    expect(saved(ty).postRead.target.client_type).toBe("pc");
    expect((await step("type-restore", { target: String(i) })).exitCode).toBe(0);
  });

  it("--dry-run prints the body (masked) and sends nothing", async () => {
    const i = await indexOf("0014");
    const r = await run({ step: "block", target: String(i), dryRun: true, link: undefined });
    expect(r.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/will send CLIENT_LIST_BLOCK/);
    expect(lines.join("\n")).not.toMatch(/MAC-00000014/);
  });

  it("shape is refused while a rename is unrestored, and the restore uses the recorded MAC", async () => {
    const i = await indexOf("0014");
    expect((await step("rename", { target: String(i), name: "Verify test" })).exitCode).toBe(0);
    const conns = fake!.stats.connections;
    expect((await run({ step: "shape" })).exitCode).toBe(2);
    expect(fake!.stats.connections).toBe(conns);
    // a reordered map must not restore onto another device
    const file = join(out, "targets.local.json");
    const map = JSON.parse(readFileSync(file, "utf8"));
    const other = map.find((m: { index: number }) => m.index !== i);
    writeFileSync(
      file,
      JSON.stringify(
        map.map((m: { index: number }) => (m.index === i ? { ...other, index: i } : m)),
      ),
    );
    const writes = fake!.stats.writes;
    expect((await step("rename-restore", { target: String(i) })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(writes);
  });

  it("a restore needs the device to still hold the value the write set", async () => {
    const i = await indexOf("0014");
    await step("rename", { target: String(i), name: "Verify test" });
    const file = join(out, "pending.local.json");
    const rec = JSON.parse(readFileSync(file, "utf8"));
    rec[0].set = "eA==";
    writeFileSync(file, JSON.stringify(rec));
    const writes = fake!.stats.writes;
    expect((await step("rename-restore", { target: String(i) })).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(writes);
  });

  it("rename-restore sends the recorded base64 exactly", async () => {
    const i = await indexOf("0014");
    await step("rename", { target: String(i), name: "Verify test" });
    const back = await step("rename-restore", { target: String(i) });
    const sent = back.bodies[0]!.params as { client_list: { name: string }[] };
    expect(sent.client_list[0]!.name).toBe("RGV2aWNlLTY=");
  });

  it("unblock only follows this script's own block; a blank name is refused", async () => {
    const pre = await shape();
    const blockedIdx = pre.offline.find((o) => o.masked.endsWith("0010"))!.index;
    expect((await step("unblock", { target: String(blockedIdx) })).exitCode).toBe(2);
    // already blocked: rename and block refuse it
    expect((await step("block", { target: String(blockedIdx) })).exitCode).toBe(1);
    expect((await step("rename", { target: String(blockedIdx), name: "x" })).exitCode).toBe(1);
    expect((await step("rename", { target: String(blockedIdx), name: "  " })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
    expect(lines.join("\n")).toMatch(/already blocked/);
  });

  it("unblock finds a device that has left the client list", async () => {
    await fake!.stop();
    const base = loadFixtures();
    const reads = new Map(base.reads);
    const blocked = structuredClone(reads.get(0x4018)) as { client_list: unknown[] };
    blocked.client_list.push({ mac: "MAC-00000099", name: "RGV2aWNlLTY=", client_type: "phone" });
    reads.set(0x4018, blocked);
    fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp } });
    await shape();
    writeFileSync(
      join(out, "targets.local.json"),
      JSON.stringify([
        {
          index: 0,
          mac: "MAC-00000099",
          masked: maskMac("MAC-00000099"),
          nameB64: "RGV2aWNlLTY=",
          name: "Device-6",
          clientType: "phone",
          blocked: true,
        },
      ]),
    );
    writeFileSync(
      join(out, "pending.local.json"),
      JSON.stringify([
        {
          kind: "block",
          mac: "MAC-00000099",
          masked: maskMac("MAC-00000099"),
          original: null,
          set: "blocked",
          at: 1,
        },
      ]),
    );
    const u = await step("unblock", { target: "0" });
    expect(u.exitCode).toBe(0);
    expect(saved(u).postRead.targetBlocked).toBe(false);
    expect(JSON.parse(readFileSync(join(out, "pending.local.json"), "utf8"))).toEqual([]);
  });

  it("the suggested IP for the edit differs from the throwaway's current one", async () => {
    const ip = (await shape()).suggestedIp;
    expect((await step("reservation-add", { ip })).exitCode).toBe(0);
    expect((await shape()).suggestedIp).not.toBe(ip);
  });

  it("a second rename, type or block on a MAC with an unrestored one is refused", async () => {
    const i = await indexOf("0014");
    await step("rename", { target: String(i), name: "Verify test" });
    const writes = fake!.stats.writes;
    expect((await step("rename", { target: String(i), name: "Again" })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(writes);
  });

  it("a write that was sent and failed still leaves a pending record", async () => {
    const i = await indexOf("0014");
    await fake!.stop();
    fake = await startFakeDeco({ behavior: { writesStick: false } });
    await shape();
    const r = await step("rename", { target: String(i), name: "Verify test" });
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBeGreaterThan(0);
    const rec = JSON.parse(readFileSync(join(out, "pending.local.json"), "utf8"));
    expect(rec).toHaveLength(1);
    expect(rec[0].kind).toBe("rename");
    expect((await run({ step: "shape" })).exitCode).toBe(2);
  });

  it("type write-back sends the current type", async () => {
    const i = await indexOf("0014");
    const r = await step("type-writeback", { target: String(i) });
    expect(r.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(1);
    expect(readdirSync(out)).not.toContain("pending.local.json");
  });

  const onlineIndex = async (tail: string) => {
    await shape();
    const map = JSON.parse(readFileSync(join(out, "targets.local.json"), "utf8"));
    return String(map.find((m: { mac: string }) => m.mac.endsWith(tail)).index);
  };

  it("mesh: write-back, change, restore", async () => {
    const target = await onlineIndex("0012");
    expect((await step("mesh-writeback", { target })).exitCode).toBe(0);
    const change = await step("mesh", { target });
    expect(change.exitCode).toBe(0);
    const sent = change.bodies[0]!.params as { client_list: Record<string, unknown>[] };
    expect(sent.client_list[0]!.user_set_name_type).toBe(false);
    const changed = saved(change).postRead.target;
    expect(changed.mesh).toBe(sent.client_list[0]!.client_mesh);
    // the name is untouched by a user_set_name_type false write
    expect(changed.name).toBe("Device-4");
    const back = await step("mesh-restore", { target });
    expect(back.exitCode).toBe(0);
    expect(saved(back).postRead.target.mesh).toBe(!changed.mesh);
    expect(fake!.stats.writes).toBe(3);
  });

  // A Deco like ours: the flag is ignored while the switch is off.
  const isolationDeco = async (
    over: { enable?: boolean; flagged?: string[]; writesStick?: boolean } = {},
  ) => {
    await fake!.stop();
    const base = loadFixtures();
    const reads = new Map(base.reads);
    if (over.enable !== undefined) reads.set(0x4302, { enable: over.enable });
    if (over.flagged) {
      const list = structuredClone(reads.get(0x4012)) as { client_list: { mac: string }[] };
      list.client_list = list.client_list.map((c) =>
        over.flagged!.includes(c.mac) ? { ...c, enable_isolation: true } : c,
      );
      reads.set(0x4012, list);
    }
    fake = await startFakeDeco({
      fixtures: { reads, tdp: base.tdp },
      behavior: { isolationNeedsSwitch: true, writesStick: over.writesStick ?? true },
    });
  };
  const pendingKinds = () =>
    (JSON.parse(readFileSync(join(out, "pending.local.json"), "utf8")) as { kind: string }[]).map(
      (p) => p.kind,
    );

  it("isolation: switch on, flag, flag off, switch off, one job each", async () => {
    await isolationDeco();
    const target = await onlineIndex("0012");
    // the flag needs the switch
    expect((await step("isolation", { target })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/run --step global-on first/);
    expect(fake!.stats.writes).toBe(0);

    const on = await step("global-on");
    expect(on.exitCode).toBe(0);
    expect(on.bodies[0]).toEqual({ operation: "set", params: { enable: true } });
    expect(lines).toContain(SWITCH_LEFT_ON);
    const flag = await step("isolation", { target });
    expect(flag.exitCode).toBe(0);
    expect(saved(flag).postRead.target.isolation).toBe(true);
    // the switch cannot go off and leave the device on the list unnoticed
    expect((await step("global-off")).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(2);
    const unflag = await step("isolation-restore", { target });
    expect(unflag.exitCode).toBe(0);
    expect(saved(unflag).postRead.target.isolation).toBe(false);
    lines = [];
    const off = await step("global-off");
    expect(off.exitCode).toBe(0);
    expect(saved(off).postRead).toEqual({ enabled: false, isolated: 0 });
    expect(lines).not.toContain(SWITCH_LEFT_ON);
    expect(pendingKinds()).toEqual([]);
    expect(fake!.stats.writes).toBe(4);
    expect(lines.join("\n")).not.toContain("MAC-00000012");
  });

  it("the switch only goes on with an empty list, and nothing is added to a list in use", async () => {
    await isolationDeco({ flagged: ["MAC-00000013"] });
    expect((await step("global-on")).exitCode).toBe(1);
    await isolationDeco({ enable: true, flagged: ["MAC-00000013"] });
    const target = await onlineIndex("0012");
    expect((await step("isolation", { target })).exitCode).toBe(1);
    expect((await step("global-writeback")).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/ask the user/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("global-off --leave-flagged turns the switch off with a warning", async () => {
    await isolationDeco({ enable: true, flagged: ["MAC-00000012"] });
    const record = { kind: "global", mac: "", masked: "", original: "false", set: "true", at: 1 };
    writeFileSync(join(out, "pending.local.json"), JSON.stringify([record]));
    expect((await step("global-off")).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/--leave-flagged/);
    expect(fake!.stats.writes).toBe(0);
    const off = await step("global-off", { leaveFlagged: true });
    expect(off.exitCode).toBe(0);
    expect(lines.join("\n")).toMatch(/WARNING: Device-4 .* stays on the isolation list/);
    expect(saved(off).postRead).toEqual({ enabled: false, isolated: 1 });
    expect(fake!.stats.writes).toBe(1);
  });

  it("isolation-restore with the switch off points to the Deco app", async () => {
    await isolationDeco({ flagged: ["MAC-00000012"] });
    const record = {
      kind: "isolation",
      mac: "MAC-00000012",
      masked: maskMac("MAC-00000012"),
      original: "false",
      set: "true",
      at: 1,
    };
    writeFileSync(join(out, "pending.local.json"), JSON.stringify([record]));
    const target = await onlineIndex("0012").catch(() => null);
    expect(target).toBeNull(); // shape is refused while the record is there
    writeFileSync(
      join(out, "targets.local.json"),
      JSON.stringify([
        {
          index: 0,
          mac: "MAC-00000012",
          masked: maskMac("MAC-00000012"),
          nameB64: "RGV2aWNlLTQ=",
          name: "Device-4",
          clientType: "phone",
          blocked: false,
          online: true,
        },
      ]),
    );
    expect((await step("isolation-restore", { target: "0" })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/remove it in the Deco app/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a flag that does not stick stops writes and says the switch is still on", async () => {
    await isolationDeco({ enable: true, writesStick: false });
    const target = await onlineIndex("0012");
    expect((await step("isolation", { target })).exitCode).toBe(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect(lines).toContain(SWITCH_LEFT_ON);
  });

  it("a restore of something already back clears the record and sends nothing", async () => {
    const target = await onlineIndex("0012");
    const file = join(out, "pending.local.json");
    const record = {
      kind: "mesh",
      mac: "MAC-00000012",
      masked: maskMac("MAC-00000012"),
      original: "true",
      set: "false",
      at: 1,
      unverified: true,
    };
    writeFileSync(file, JSON.stringify([record]));
    // an unverified record does not block shape
    expect((await run({ step: "shape" })).exitCode).toBe(0);
    expect((await step("mesh-restore", { target })).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
    expect(fake!.stats.writes).toBe(0);
  });

  it("global-off with the switch already off clears its record, but not in a dry run", async () => {
    const file = join(out, "pending.local.json");
    const record = { kind: "global", mac: "", masked: "", original: "false", set: "true", at: 1 };
    writeFileSync(file, JSON.stringify([record]));
    expect((await run({ step: "global-off" })).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
    expect((await step("global-off")).exitCode).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
    expect(fake!.stats.writes).toBe(0);
  });

  it("a failure after the send stops writes, and is thrown", async () => {
    const i = await indexOf("0014");
    // the pending file cannot be written
    mkdirSync(join(out, "pending.local.json"));
    await expect(step("rename", { target: String(i), name: "Verify test" })).rejects.toThrow();
    expect(lines.join("\n")).toMatch(/STOPPED: the run failed after sending/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  it("Specified Connection: pins where the device is, then back to Auto", async () => {
    const target = await onlineIndex("0012");
    expect((await step("link-auto", { target })).exitCode).toBe(2);
    expect((await step("link-writeback", { target })).exitCode).toBe(0);
    const pin = await step("link-pin", { target });
    expect(pin.exitCode).toBe(0);
    expect(saved(pin).postRead.target.link).toEqual({
      band_auto: false,
      band: ["band5"],
      device_auto: false,
      device_id: "DEC0DE0000000000000000000000000000000004",
    });
    const auto = await step("link-auto", { target });
    expect(auto.exitCode).toBe(0);
    expect(saved(auto).postRead.target.link).toEqual({ band_auto: true, device_auto: true });
  });

  it("remove takes one offline client; clear-all only the offline ones shape listed", async () => {
    const i = await indexOf("0014");
    const dry = await run({ step: "clear-all" });
    expect(dry.exitCode).toBe(0);
    expect(fake!.stats.writes).toBe(0);
    const one = await step("remove", { target: String(i) });
    expect(one.exitCode).toBe(0);
    expect(one.bodies[0]!.params).toEqual({ client_list: [{ mac: "MAC-00000014" }] });
    expect(saved(one).postRead.removed).toBe(1);
    await shape();
    const all = await step("clear-all");
    expect(all.exitCode).toBe(0);
    const gone = (all.bodies[0]!.params as { client_list: { mac: string }[] }).client_list;
    // neither the blocked MAC-00000010 nor an online one
    expect(gone.map((c) => c.mac)).not.toContain("MAC-00000010");
    expect(gone.map((c) => c.mac)).not.toContain("MAC-00000012");
  });

  // The process dies once the job ends, before the run saves anything more.
  const killedAtJob = () => {
    let thrown = false;
    return (line: string) => {
      lines.push(line);
      if (!thrown && line.startsWith("job ")) {
        thrown = true;
        throw new Error("killed");
      }
    };
  };
  const records = () => JSON.parse(readFileSync(join(out, "pending.local.json"), "utf8"));

  it("a killed global-on or isolation run can still be undone", { timeout: 30_000 }, async () => {
    await isolationDeco();
    const target = await onlineIndex("0012");
    await expect(step("global-on", { print: killedAtJob() })).rejects.toThrow("killed");
    expect(records()).toMatchObject([{ kind: "global", set: "true", pending: true }]);
    policyRepo.clear(t.db);
    expect((await step("global-off")).exitCode).toBe(0);
    expect(records()).toEqual([]);

    expect((await step("global-on")).exitCode).toBe(0);
    await expect(step("isolation", { target, print: killedAtJob() })).rejects.toThrow("killed");
    expect(records().at(-1)).toMatchObject({ kind: "isolation", set: "true", pending: true });
    policyRepo.clear(t.db);
    expect((await step("isolation-restore", { target })).exitCode).toBe(0);
    expect((await step("global-off")).exitCode).toBe(0);
    expect(records()).toEqual([]);
  });

  it("isolation takes a phone only, and the dry run names the target", async () => {
    await isolationDeco({ enable: true });
    const iot = await onlineIndex("0013");
    expect((await step("isolation", { target: iot })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/only a phone/);
    const phone = await onlineIndex("0012");
    lines = [];
    expect((await run({ step: "isolation", target: phone })).exitCode).toBe(0);
    expect(lines).toContain(`target: Device-4 ${maskMac("MAC-00000012")} (phone)`);
    expect(fake!.stats.writes).toBe(0);
  });

  it("global-on is refused while an entry does not say whether it is on the list", async () => {
    await fake!.stop();
    const base = loadFixtures();
    const reads = new Map(base.reads);
    const list = structuredClone(reads.get(0x4012)) as { client_list: object[] };
    delete (list.client_list.at(-1) as { enable_isolation?: boolean }).enable_isolation;
    reads.set(0x4012, list);
    fake = await startFakeDeco({ fixtures: { reads, tdp: base.tdp } });
    expect((await step("global-on")).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/does not say/);
    expect(fake!.stats.writes).toBe(0);
  });

  it("blocks an online phone, says it loses Wi-Fi, and unblocks it", async () => {
    const target = await onlineIndex("0012");
    lines = [];
    expect((await run({ step: "block", target })).exitCode).toBe(0);
    expect(lines).toContain("WARNING: this phone loses Wi-Fi until --step unblock");
    expect(lines).toContain(`target: Device-4 ${maskMac("MAC-00000012")} (phone)`);
    expect(fake!.stats.writes).toBe(0);
    const block = await step("block", { target });
    expect(block.exitCode).toBe(0);
    // the body blockClient builds: the MAC, name and type as read
    expect(block.bodies[0]).toEqual({
      operation: "block",
      params: {
        client_list: [{ mac: "MAC-00000012", name: "RGV2aWNlLTQ=", client_type: "phone" }],
      },
    });
    const back = await step("unblock", { target });
    expect(back.exitCode).toBe(0);
    expect(back.bodies[0]).toEqual({
      operation: "unblock",
      params: { client_list: ["MAC-00000012"] },
    });
    expect(saved(back).postRead.targetBlocked).toBe(false);
    expect(records()).toEqual([]);
  });

  it("refuses to block an online device that is not a phone, or this device", async () => {
    const iot = await onlineIndex("0013");
    expect((await step("block", { target: iot })).exitCode).toBe(1);
    expect(lines.join("\n")).toMatch(/only a phone/);
    const phone = await onlineIndex("0012");
    const host = () => ({
      macs: new Set<string>(),
      ips: new Set(["192.168.68.2", "192.168.68.100"]),
    });
    expect((await step("block", { target: phone, host })).exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
    expect(records()).toEqual([]);
  });

  it("a killed block run can still be unblocked", async () => {
    const target = await onlineIndex("0012");
    await expect(step("block", { target, print: killedAtJob() })).rejects.toThrow("killed");
    expect(records()).toMatchObject([{ kind: "block", pending: true }]);
    policyRepo.clear(t.db);
    expect((await step("unblock", { target })).exitCode).toBe(0);
    expect(records()).toEqual([]);
  });

  it("unblock of a device that never made the block list clears the record, sending nothing", async () => {
    const target = await onlineIndex("0012");
    const record = {
      kind: "block",
      mac: "MAC-00000012",
      masked: maskMac("MAC-00000012"),
      original: null,
      set: "blocked",
      at: 1,
      pending: true,
    };
    writeFileSync(join(out, "pending.local.json"), JSON.stringify([record]));
    expect((await step("unblock", { target })).exitCode).toBe(0);
    expect(records()).toEqual([]);
    expect(fake!.stats.writes).toBe(0);
  });

  it("the panel host and this device are refused", async () => {
    await isolationDeco({ enable: true });
    const target = await onlineIndex("0012");
    const r = await step("isolation", {
      target,
      host: () => ({ macs: new Set<string>(), ips: new Set(["192.168.68.2", "192.168.68.100"]) }),
    });
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
  });
});
