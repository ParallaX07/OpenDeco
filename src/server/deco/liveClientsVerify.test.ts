// scripts/live/clients-verify.ts against the fake Deco: a live-only script, so
// it gets an injected env, a temp "live" DB and a session pointed at the fake.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { maskMac, runClientsVerify, THROWAWAY_MAC } from "../../../scripts/live/clients-verify.ts";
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

  it("refuses without --confirm, without --link ethernet, and when writes are stopped", async () => {
    await shape();
    const sent = fake!.stats.connections;
    expect((await run({ step: "reservation-add", ip: "192.168.68.240" })).exitCode).toBe(2);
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
});
