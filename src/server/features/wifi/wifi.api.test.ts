import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { wifiPasswordsSchema, wifiViewSchema } from "../../../shared/schemas/wifi.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
const b64 = (s: string) => Buffer.from(s).toString("base64");
const MAIN_PASS = "main-pass-zz-123";
const GUEST_PASS = "guest-pass-zz-123";
const IOT_PASS = "iot-pass-zz-1234";

// In-memory Deco: reads from the fixtures (Wi-Fi passwords filled in), WIRELESS_SET
// merged by the fake Deco's own applier, the extras replacing their keys. Like the
// router it reads a guest duration back as a string.
function memoryDeco(opts: { bothBandsOn?: boolean } = {}) {
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const get = (name: string) => {
    if (!state.has(name)) {
      const v = structuredClone(fixtures.reads.get(getEntry(name)!.opcode)) as any;
      if (name === "WIRELESS_GET") {
        for (const b of ["band2_4", "band5_1"]) v[b].host.password = b64(MAIN_PASS);
        for (const b of ["band2_4", "band5_1"]) v[b].guest.password = b64(GUEST_PASS);
        for (const b of ["band2_4", "band5_1"]) v[b].iot.password = b64(IOT_PASS);
        for (const b of ["band2_4", "band5_1"]) v[b].guest.encryption_mode = "wpa2";
        if (opts.bothBandsOn) v.band2_4.host.enable = true;
      }
      state.set(name, v);
    }
    return state.get(name);
  };
  const port: RouterPort = {
    async read(name) {
      await Promise.resolve();
      return structuredClone(get(name));
    },
    async write(name, body) {
      sent.push({ name, body: structuredClone(body) });
      const p = structuredClone(body.params);
      if (name === "WIRELESS_SET") {
        const next = WRITE_APPLIERS[0x4008]!.apply(get("WIRELESS_GET"), p) as any;
        for (const b of ["band2_4", "band5_1"]) {
          if (next[b].guest.access_duration !== undefined) {
            next[b].guest.access_duration = String(next[b].guest.access_duration);
          }
        }
        state.set("WIRELESS_GET", next);
      } else {
        const read = {
          FAST_ROAMING_SET: "FAST_ROAMING_GET",
          BEAMFORMING_SET: "BEAMFORMING_GET",
          WIFI_SCHEDULE_SETTINGS_SET: "WIFI_SCHEDULE_SETTINGS_GET",
        }[name]!;
        Object.assign(get(read), p);
      }
    },
  };
  return { port, sent, get };
}

let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
// WIRELESS_SET's opcode is not enabled in denylist.ts yet (amendment pending):
// the tests enable it through the gate's test hook.
beforeEach(() => {
  t = makeTempDb();
  restore = overrideLimits({
    postWriteLockoutMs: 200,
    lockNeverClosedCutoffMs: 10,
    lockedPortProbeGapMs: 5,
    minRequestGapMs: 0,
    wifiReadbackSettleMs: 1,
  });
});
afterEach(() => {
  restore();
  t.cleanup();
});

async function mk(enabledAreas: string[] = ["wifi"], opts: { bothBandsOn?: boolean } = {}) {
  const deco = memoryDeco(opts);
  const session = stubSession();
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas,
    allowUnverified: true, // tests only
    enabledGuarded: new Set([0x4008]),
  });
  const app = createApp(await panelEnv(), { db: t.db, port: deco.port, session, gate });
  const api = authed(app, await login(app));
  return { app, api, deco, gate };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];
const post = (api: Api, path: string, body: unknown) => api(path, { method: "POST", body });

// POST, expect 202, wait for the job to end, return it.
async function run(ctx: Awaited<ReturnType<typeof mk>>, path: string, body: unknown) {
  const res = await post(ctx.api, path, body);
  expect(res.status, await res.clone().text()).toBe(202);
  const { jobId } = (await res.json()) as { jobId: number };
  await ctx.gate.settled();
  return writeJobsRepo.get(t.db, jobId)!;
}

describe("GET /api/wifi", () => {
  it("needs a panel login", async () => {
    const { app } = await mk();
    expect((await app.request("/api/wifi")).status).toBe(401);
    expect((await app.request("/api/wifi/passwords")).status).toBe(401);
  });

  it.each([
    ["/api/wifi/fast-roaming", "FAST_ROAMING_GET", { enabled: null }],
    ["/api/wifi/beamforming", "BEAMFORMING_GET", { enabled: null }],
    ["/api/wifi/schedule", "WIFI_SCHEDULE_SETTINGS_GET", { schedule: null }],
  ])("%s: an absent read is not reported, a failed one unavailable", async (path, name, body) => {
    const failing = async (err: Error) => {
      const { api, deco } = await mk();
      const read = deco.port.read.bind(deco.port);
      deco.port.read = async (n, o) => {
        if (n === name) throw err;
        return read(n, o);
      };
      return api;
    };
    const absent = await failing(
      Object.assign(new Error("status 12"), { name: "NotImplementedError" }),
    );
    // Twice: the second answer comes from the back-off, without a read.
    for (let i = 0; i < 2; i++) {
      const res = await absent(path);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject(body);
    }
    expect((await (await failing(new Error("boom")))(path)).status).toBe(503);
  });

  it("shows the M4's networks and extras", async () => {
    const { api } = await mk();
    const v = wifiViewSchema.parse(await (await api("/api/wifi")).json());
    expect(v.main).toEqual({
      ssid: "Deco-Main",
      security: "wpa2",
      hidden: false,
      bands: { band2_4: false, band5_1: true },
    });
    expect(v.guest).toMatchObject({
      enabled: false,
      ssid: "Deco-Guest",
      hasPassword: true,
      durationSeconds: -1,
    });
    const of = async (path: string) => (await api(path)).json();
    expect(await of("/api/wifi/fast-roaming")).toMatchObject({ enabled: false });
    expect(await of("/api/wifi/beamforming")).toMatchObject({ enabled: true });
    expect(await of("/api/wifi/schedule")).toMatchObject({
      schedule: { enabled: false, timeBegin: 0, timeEnd: 420, keep24GhzOn: false },
    });
  });
});

describe("passwords", () => {
  it("the reveal endpoint returns them decoded; no other response carries one", async () => {
    const ctx = await mk(["wifi"], { bothBandsOn: true });
    const { api } = ctx;
    expect(wifiPasswordsSchema.parse(await (await api("/api/wifi/passwords")).json())).toEqual({
      main: MAIN_PASS,
      guest: GUEST_PASS,
      iot: IOT_PASS,
    });

    const job = await run(ctx, "/api/wifi/guest", { ssid: "Visitors" });
    const bodies = [
      await (await api("/api/wifi")).text(),
      await (await api(`/api/jobs/${job.id}`)).text(),
      await (await api("/api/audit")).text(),
      await (await post(api, "/api/wifi/main", { ssid: "x", confirm: "nope" })).text(),
    ];
    // a password change: the audit row and job view must mask it
    const changed = await run(ctx, "/api/wifi/main", {
      password: "brand-new-pass-1",
      confirm: "wifi",
    });
    bodies.push(await (await api(`/api/jobs/${changed.id}`)).text());
    bodies.push(await (await api("/api/audit")).text());
    for (const b of bodies) {
      expect(b).not.toContain(MAIN_PASS);
      expect(b).not.toContain(GUEST_PASS);
      expect(b).not.toContain(IOT_PASS);
      expect(b).not.toContain(b64(MAIN_PASS));
      expect(b).not.toContain("brand-new-pass-1");
      expect(b).not.toContain(b64("brand-new-pass-1"));
    }
  });
});

describe("guest", () => {
  it("on, then off: the verified partial, both bands, nothing else", async () => {
    const ctx = await mk();
    for (const enabled of [true, false]) {
      const job = await run(ctx, "/api/wifi/guest", { enabled });
      expect(job.state).toBe("done");
      const body = ctx.deco.sent.at(-1)!;
      expect(body).toEqual({
        name: "WIRELESS_SET",
        body: {
          operation: "set",
          params: {
            band2_4: { guest: { enable: enabled } },
            band5_1: { guest: { enable: enabled } },
          },
        },
      });
      expect(ctx.deco.get("WIRELESS_GET").band5_1.guest.enable).toBe(enabled);
    }
    expect(ctx.deco.get("WIRELESS_GET").band2_4.radio).toBeDefined(); // untouched
  });

  it("name, password and security round-trip", async () => {
    const ctx = await mk();
    expect((await run(ctx, "/api/wifi/guest", { ssid: "Visitors" })).state).toBe("done");
    expect(
      (await run(ctx, "/api/wifi/guest", { security: "wpa2", password: "another-pass-9" })).state,
    ).toBe("done");
    const g = ctx.deco.get("WIRELESS_GET").band2_4.guest;
    expect(g).toMatchObject({
      ssid: b64("Visitors"),
      password: b64("another-pass-9"),
      encryption_mode: "wpa2",
    });
    expect((await run(ctx, "/api/wifi/guest", { security: "none" })).state).toBe("done");
    expect(ctx.deco.get("WIRELESS_GET").band5_1.guest).toMatchObject({
      encryption_mode: "none",
      password: "",
    });
  });

  it("duration goes as an int and verifies against the string the Deco reads back", async () => {
    const ctx = await mk();
    const job = await run(ctx, "/api/wifi/guest", { durationSeconds: 3600 });
    expect(job.state).toBe("done");
    expect(ctx.deco.sent[0]!.body.params).toMatchObject({
      band2_4: { guest: { access_duration: 3600 } },
    });
    expect(ctx.deco.get("WIRELESS_GET").band2_4.guest.access_duration).toBe("3600");
  });

  it("is refused while the area is off", async () => {
    const ctx = await mk([]);
    const res = await post(ctx.api, "/api/wifi/guest", { enabled: true });
    expect(res.status).toBe(409);
    expect(ctx.deco.sent).toEqual([]);
  });
});

describe("main network", () => {
  it("is refused without the typed word, and nothing is sent", async () => {
    const ctx = await mk(["wifi"], { bothBandsOn: true });
    for (const confirm of ["", "yes", "WIFI"]) {
      const res = await post(ctx.api, "/api/wifi/main", { ssid: "NewName", confirm });
      expect(res.status).toBe(400);
      expect((await res.json()) as object).toMatchObject({ reason: "unconfirmed" });
    }
    expect(ctx.deco.sent).toEqual([]);
  });

  it("is refused while a band is off: only a Band change is allowed then", async () => {
    const ctx = await mk();
    const res = await post(ctx.api, "/api/wifi/main", { ssid: "NewName", confirm: "wifi" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/band is off/i);
    expect(ctx.deco.sent).toEqual([]);
  });

  it("with the word: the 5-key host object per band, as read plus the change", async () => {
    const ctx = await mk(["wifi"], { bothBandsOn: true });
    const job = await run(ctx, "/api/wifi/main", { ssid: "NewName", confirm: "wifi" });
    expect(job.state).toBe("done");
    const params = ctx.deco.sent[0]!.body.params as any;
    expect(params.band2_4.host).toEqual({
      enable: true,
      ssid: b64("NewName"),
      password: b64(MAIN_PASS),
      encryption_mode: "wpa2",
      enable_hide_ssid: false,
    });
    expect(Object.keys(params.band5_1)).toEqual(["host"]);
    expect(params.band5_1.host.enable).toBe(true);
  });

  it("refuses a security change (not verified on the M4) with a 400 and sends nothing", async () => {
    const ctx = await mk(["wifi"], { bothBandsOn: true });
    const res = await post(ctx.api, "/api/wifi/main", { security: "wpa2+wpa", confirm: "wifi" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/main-security/);
    expect(ctx.deco.sent).toEqual([]);
  });

  it("refuses the 5 GHz band toggle with a 400 and sends nothing", async () => {
    const ctx = await mk(["wifi"], { bothBandsOn: true });
    const res = await post(ctx.api, "/api/wifi/main", {
      band: "band5_1",
      bandEnabled: false,
      confirm: "wifi",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/5 GHz/);
    expect(ctx.deco.sent).toEqual([]);
  });

  it("never turns both bands off, and turns a band back on", async () => {
    const ctx = await mk();
    const res = await post(ctx.api, "/api/wifi/main", {
      band: "band5_1",
      bandEnabled: false,
      confirm: "wifi",
    });
    expect(res.status).toBe(400);
    expect(ctx.deco.sent).toEqual([]);
    const job = await run(ctx, "/api/wifi/main", {
      band: "band2_4",
      bandEnabled: true,
      confirm: "wifi",
    });
    expect(job.state).toBe("done");
    expect(Object.keys(ctx.deco.sent[0]!.body.params)).toEqual(["band2_4"]);
    expect(ctx.deco.get("WIRELESS_GET").band2_4.host.enable).toBe(true);
  });
});

describe("extras", () => {
  it("fast roaming and beamforming round-trip", async () => {
    const ctx = await mk();
    expect((await run(ctx, "/api/wifi/fast-roaming", { enabled: true })).state).toBe("done");
    expect(ctx.deco.get("FAST_ROAMING_GET")).toEqual({ enable: true });
    expect((await run(ctx, "/api/wifi/beamforming", { enabled: false })).state).toBe("done");
    expect(ctx.deco.get("BEAMFORMING_GET")).toEqual({ enable: false });
    expect(ctx.deco.sent.map((s) => s.body)).toEqual([
      { operation: "set", params: { enable: true } },
      { operation: "set", params: { enable: false } },
    ]);
  });

  it("turning the Wi-Fi schedule off sends all 5 keys, the times as read, behind its own word", async () => {
    const ctx = await mk();
    const read = ctx.deco.get("WIFI_SCHEDULE_SETTINGS_GET");
    Object.assign(read, { enable: true });
    const body = { enabled: false, timeBegin: 60, timeEnd: 60, keep24GhzOn: true };
    expect((await post(ctx.api, "/api/wifi/schedule", { ...body, confirm: "wifi" })).status).toBe(
      400,
    );
    expect(ctx.deco.sent).toEqual([]);
    const job = await run(ctx, "/api/wifi/schedule", { ...body, confirm: "wifi-schedule" });
    expect(job.state).toBe("done");
    // the router flips has_set_wifi_schedule itself (live job 43): it is sent but not verified
    expect(JSON.parse(job.expectedJson)).not.toHaveProperty("has_set_wifi_schedule");
    expect(JSON.parse(job.expectedJson)).toHaveProperty("time_begin");
    expect(ctx.deco.sent[0]!.body.params).toEqual({
      has_set_wifi_schedule: true,
      enable: false,
      time_begin: 0,
      time_end: 420,
      enable_band2_4: false,
    });
  });

  it("rejects a malformed request", async () => {
    const { api } = await mk();
    expect((await post(api, "/api/wifi/fast-roaming", { enabled: "yes" })).status).toBe(400);
    expect(
      (
        await post(api, "/api/wifi/schedule", {
          enabled: true,
          timeBegin: 2000,
          timeEnd: 1,
          keep24GhzOn: false,
          confirm: "wifi",
        })
      ).status,
    ).toBe(400);
  });
});
