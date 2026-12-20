// scripts/live/wifi-verify.ts: the pure step builder, and whole runs against the
// fake Deco (a live-only script gets an injected env, a temp "live" DB and a
// session pointed at the fake). Nothing here touches a network.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  STEPS,
  maskBody,
  planStep,
  runWifiVerify,
  type Reads,
  type Step,
} from "../../../scripts/live/wifi-verify.ts";
import { policyRepo } from "../gate/policy.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { overrideLimits } from "../testing/limits.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const LIVE = parseEnv({ DECO_MODE: "live" });
const base = loadFixtures();

// The M4's Wi-Fi read with real credentials and both bands on.
function wireless(over: (w: any) => void = () => {}) {
  const w = structuredClone(base.reads.get(0x4009)) as any;
  for (const b of ["band2_4", "band5_1"]) {
    w[b].host.enable = true;
    w[b].host.password = b64("main-pass-123");
  }
  over(w);
  return w;
}
const reads = (w = wireless()): Reads => ({
  wireless: w,
  fastRoaming: base.reads.get(0x4208),
  beamforming: base.reads.get(0x421b),
  schedule: base.reads.get(0x43c2),
});
const bodies = (step: Step, r = reads(), opts = {}) => {
  const p = planStep(step, r, { confirm: "wifi", ...opts });
  if (!p.ok) throw new Error(p.why);
  return p.requests.map((x) => x.body.params as any);
};

describe("planStep", () => {
  it("every step plans a restore as its last request", () => {
    for (const step of STEPS) {
      const p = planStep(step, reads(), {
        ssid: "Tmp-name",
        password: "tmp-pass-9999",
        band: "band2_4",
        confirm: "wifi",
      });
      // guest-off needs the guest on, guest-on off: those two are single requests
      if (step === "guest-off") expect(p.ok).toBe(false);
      else expect(p.ok, step).toBe(true);
    }
  });

  it("guest steps send only the guest delta on both bands", () => {
    const [on] = bodies("guest-on");
    expect(on).toEqual({
      band2_4: { guest: { enable: true } },
      band5_1: { guest: { enable: true } },
    });
    const [temp, restore] = bodies("guest-ssid");
    expect(temp.band5_1.guest).toEqual({ ssid: b64("Deco-Guest-test") });
    expect(restore.band5_1.guest).toEqual({ ssid: b64("Deco-Guest") });
    const [secure, open] = bodies("guest-security", reads(), { password: "temp-guest-1" });
    expect(secure.band2_4.guest).toEqual({
      encryption_mode: "wpa2",
      password: b64("temp-guest-1"),
    });
    expect(open.band2_4.guest).toEqual({ encryption_mode: "none", password: "" });
    const [t, back] = bodies("guest-duration");
    expect(t.band2_4.guest).toEqual({ access_duration: 3600 }); // an int
    expect(back.band2_4.guest).toEqual({ access_duration: -1 });
  });

  it("guest steps that need the guest off refuse when it is on, and guest-off the reverse", () => {
    const on = reads(
      wireless((w) => ["band2_4", "band5_1"].forEach((b) => (w[b].guest.enable = true))),
    );
    for (const step of ["guest-on", "guest-ssid", "guest-security", "guest-duration"] as const) {
      expect(planStep(step, on).ok, step).toBe(false);
    }
    expect(bodies("guest-off", on)).toHaveLength(1);
  });

  it("extras: write-back first, then flip, then restore; the schedule is a write-back with has_set_wifi_schedule true", () => {
    expect(bodies("fast-roaming").map((p) => p.enable)).toEqual([false, true, false]);
    expect(bodies("beamforming").map((p) => p.enable)).toEqual([true, false, true]);
    expect(bodies("schedule")).toEqual([
      {
        has_set_wifi_schedule: true,
        enable: false,
        time_begin: 0,
        time_end: 420,
        enable_band2_4: false,
      },
    ]);
  });

  it("main steps send the 5-key host object; text needs temp values; band needs the other band on", () => {
    const [flip, back] = bodies("main-hide");
    expect(flip.band5_1.host.enable_hide_ssid).toBe(true);
    expect(back.band5_1.host.enable_hide_ssid).toBe(false);
    expect(planStep("main-text", reads(), { confirm: "wifi" }).ok).toBe(false);
    const [temp, restore] = bodies("main-text", reads(), {
      ssid: "Tmp-name",
      password: "tmp-pass-9999",
    });
    expect(temp.band2_4.host).toMatchObject({
      ssid: b64("Tmp-name"),
      password: b64("tmp-pass-9999"),
    });
    expect(restore.band2_4.host).toMatchObject({
      ssid: b64("Deco-Main"),
      password: b64("main-pass-123"),
    });
    const [off, on] = bodies("band", reads(), { band: "band2_4" });
    expect(Object.keys(off)).toEqual(["band2_4"]);
    expect([off.band2_4.host.enable, on.band2_4.host.enable]).toEqual([false, true]);
    const otherOff = reads(wireless((w) => (w.band5_1.host.enable = false)));
    expect(planStep("band", otherOff, { band: "band2_4", confirm: "wifi" }).ok).toBe(false);
    expect(planStep("band", reads(), { confirm: "wifi" }).ok).toBe(false);
  });

  it("refuses a restore it could not send (a password the router would refuse) before anything is sent", () => {
    const masked = reads(
      wireless((w) => ["band2_4", "band5_1"].forEach((b) => (w[b].host.password = b64("short")))),
    );
    expect(
      planStep("main-text", masked, { ssid: "Tmp", password: "tmp-pass-9999", confirm: "wifi" }).ok,
    ).toBe(false);
  });

  it("refuses a restore whose read value does not round-trip through base64", () => {
    for (const bad of ["Zm9vYg", "not base64!", "Zm9vYh=="]) {
      const p = planStep("main-text", reads(wireless((w) => (w.band5_1.host.ssid = bad))), {
        ssid: "Tmp",
        password: "tmp-pass-9999",
        confirm: "wifi",
      });
      expect(p.ok, bad).toBe(false);
    }
    const guest = reads(wireless((w) => (w.band2_4.guest.ssid = "Zm9vYg")));
    expect(planStep("guest-ssid", guest, { confirm: "wifi" }).ok).toBe(false);
  });

  it("masks passwords in what it prints", () => {
    const p = planStep("main-text", reads(), {
      ssid: "Tmp",
      password: "tmp-pass-9999",
      confirm: "wifi",
    });
    expect(p.ok && JSON.stringify(maskBody(p.requests.map((r) => r.body)))).not.toMatch(
      new RegExp(`${b64("tmp-pass-9999")}|${b64("main-pass-123")}`),
    );
  });
});

describe("runWifiVerify (against the fake Deco)", () => {
  let fake: FakeDeco | undefined;
  let t: ReturnType<typeof makeTempDb>;
  let out: string;
  let restoreLimits: () => void;
  let lines: string[];
  const sessions: DecoSession[] = [];

  beforeEach(() => {
    t = makeTempDb();
    out = mkdtempSync(join(tmpdir(), "deco-wifiv-"));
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

  async function start(w = wireless()) {
    const r = new Map(base.reads);
    r.set(0x4009, w);
    fake = await startFakeDeco({ fixtures: { reads: r, tdp: base.tdp } });
  }
  const run = (over: Partial<Parameters<typeof runWifiVerify>[0]> = {}) =>
    runWifiVerify({
      env: LIVE,
      panelRunning: async () => false,
      db: t.db,
      step: "guest-ssid",
      yes: true,
      link: "ethernet",
      checkLink: async () => null,
      outDir: out,
      print: (l) => lines.push(l),
      makeSession: () => {
        const f = fake!;
        const s = new DecoSession({
          db: t.db,
          config: { host: f.host, email: f.email, password: f.password },
          discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
        });
        sessions.push(s);
        return s;
      },
      ...over,
    });

  it("guest-ssid: two writes (temp name, restore), read back, result file with port timing", async () => {
    await start();
    const r = await run();
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    const saved = JSON.parse(readFileSync(r.file!, "utf8"));
    expect(saved.results.map((x: { state: string }) => x.state)).toEqual(["done", "done"]);
    expect(saved.results[0].port).toHaveProperty("probes");
    expect(saved.finalReads.wireless.band5_1.guest.ssid).toBe(b64("Deco-Guest"));
  });

  it("main-hide: the typed word is passed through, flip then restore", async () => {
    await start();
    const r = await run({ step: "main-hide", confirm: "wifi" });
    expect(r.exitCode, lines.join("\n")).toBe(0);
    expect(fake!.stats.writes).toBe(2);
    expect(lines.join("\n")).not.toContain(b64("main-pass-123"));
  });

  it("sends nothing without --yes, on a dry run, off Ethernet or without the word", async () => {
    await start();
    expect((await run({ yes: false })).exitCode).toBe(2);
    expect((await run({ dryRun: true, yes: false, link: undefined })).exitCode).toBe(0);
    expect((await run({ link: "wifi" })).exitCode).toBe(2);
    expect((await run({ step: "main-hide", confirm: undefined })).exitCode).toBe(2);
    expect((await run({ step: "nope" })).exitCode).toBe(2);
    expect(fake!.stats.writes).toBe(0);
  });

  it("refuses when the route to the Deco is not wired (--link ethernet is checked)", async () => {
    await start();
    const r = await run({ checkLink: async () => "the route leaves through wlan0" });
    expect(r.exitCode).toBe(2);
    expect(lines.join("\n")).toContain("wlan0");
    expect(fake!.stats.writes).toBe(0);
  });

  it("a read that throws before the restore stops writes, names the leftover and still writes the result file", async () => {
    await start();
    let armed = false;
    const r = await run({
      print: (l) => {
        lines.push(l);
        if (/job \d+ \(.*\): done/.test(l)) armed = true;
      },
      makeSession: () => {
        const f = fake!;
        const s = new DecoSession({
          db: t.db,
          config: { host: f.host, email: f.email, password: f.password },
          discover: (host) => discover(host, { port: f.tdpPort, timeoutMs: 1_000 }),
        });
        const read = s.read.bind(s);
        s.read = (async (...a: Parameters<typeof s.read>) => {
          if (armed) throw new Error("boom");
          return read(...a);
        }) as typeof s.read;
        sessions.push(s);
        return s;
      },
    });
    const text = lines.join("\n");
    expect(r.exitCode).toBe(1);
    expect(text).toContain("STOPPED");
    expect(text).toContain("temporary value");
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    expect(r.file).not.toBeNull();
    expect(JSON.parse(readFileSync(r.file!, "utf8")).results.length).toBeGreaterThan(0);
  });

  it("a state that does not fit the step sends nothing", async () => {
    await start();
    const r = await run({ step: "guest-off" });
    expect(r.exitCode).toBe(1);
    expect(fake!.stats.writes).toBe(0);
  });
});
