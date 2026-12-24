// The newer Wi-Fi bodies (guest local access and limit, IoT, ECO Mode, Wi-Fi Schedule, WPS)
// against an in-memory Deco: what the panel may send (nothing unverified), what each body holds,
// and the gate's guards.

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  GUEST_ACCESS_DIFFERS_REASON,
  GUEST_ON_REASON,
  IOT_5GHZ_REASON,
  IOT_BANDS_REASON,
  IOT_ON_REASON,
  IOT_SETUP_REASON,
  wifiViewSchema,
} from "../../../shared/schemas/wifi.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { wirelessUndoParams } from "../../gate/wirelessBody.ts";
import { policyRepo } from "../../gate/policy.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
const b64 = (s: string) => Buffer.from(s).toString("base64");
const GUEST_PASS = "guest-pass-zz-123";
const IOT_PASS = "iot-pass-zz-1234";
const PANEL_MAC = "02-AA-BB-CC-DD-01";
const BANDS = ["band2_4", "band5_1"] as const;

type Opts = {
  // The Deco's clock as minutes after midnight (UTC zone); undefined: status 12, as on the M4.
  clockMin?: number;
  // How the panel host shows up in the client list.
  panel?: "wired-main" | "wired-satellite" | "wireless" | "absent";
  // What the Deco does besides applying a write.
  after?: (state: (name: string) => any, name: string) => void;
};

function memoryDeco(opts: Opts) {
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const get = (name: string): any => {
    if (name === "SYSTEM_TIME_GET") {
      if (opts.clockMin === undefined) throw new Error("status 12");
      return { tz_region: "UTC", time: 86_400 * 365 + opts.clockMin * 60, timezone: 0 };
    }
    if (!state.has(name)) {
      const v = structuredClone(fixtures.reads.get(getEntry(name)!.opcode)) as any;
      if (name === "WIRELESS_GET") {
        for (const b of BANDS) {
          v[b].guest.password = b64(GUEST_PASS);
          v[b].guest.encryption_mode = "wpa2";
          v[b].iot.password = b64(IOT_PASS);
        }
      }
      if (name === "CLIENT_LIST_GET" && opts.panel !== "absent") {
        const main = get("DEVICE_LIST_GET").device_list.find((n: any) => n.role === "master");
        const other = get("DEVICE_LIST_GET").device_list.find((n: any) => n.role !== "master");
        v.client_list.push({
          ...v.client_list[0],
          mac: PANEL_MAC,
          online: true,
          wire_type: opts.panel === "wireless" ? "wireless" : "wired",
          linked_device_info: {
            device_id: (opts.panel === "wired-satellite" ? other : main).device_id,
          },
        });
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
      const p = structuredClone(body.params) as any;
      if (name === "WIRELESS_SET") {
        state.set("WIRELESS_GET", WRITE_APPLIERS[0x4008]!.apply(get("WIRELESS_GET"), p));
      } else if (name === "ECO_MODE_SETTINGS_SET") {
        state.set("ECO_MODE_SETTINGS_GET", p);
      } else if (name === "WIFI_SCHEDULE_SETTINGS_SET") {
        state.set("WIFI_SCHEDULE_SETTINGS_GET", p);
      } else if (name === "WPS_SET") {
        const item = p.wps_list[0];
        const list = get("WPS_GET").wps_list;
        Object.assign(
          list.find((n: any) => n.device_id === item.device_id),
          item,
        );
      }
      opts.after?.(get, name);
    },
  };
  return { port, sent, get };
}

let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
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

// `panel`: the app's own gate (allowUnverified off). Otherwise the live scripts' gate.
async function mk(opts: Opts & { asPanel?: boolean; guardedWps?: boolean } = {}) {
  const deco = memoryDeco({ panel: "wired-main", ...opts });
  const session = stubSession();
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas: ["wifi", "eco", "wps"],
    hostMacs: () => [PANEL_MAC.toLowerCase().replaceAll("-", ":")],
    allowUnverified: !opts.asPanel,
    enabledGuarded: new Set(opts.guardedWps === false ? [0x4008] : [0x4008, 0x4216]),
  });
  const app = createApp(await panelEnv(), { db: t.db, port: deco.port, session, gate });
  const api = authed(app, await login(app));
  const post = (path: string, body: unknown) => api(path, { method: "POST", body });
  // POST, expect 202, wait for the job to end, return it.
  const run = async (path: string, body: unknown) => {
    const res = await post(path, body);
    expect(res.status, await res.clone().text()).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    return writeJobsRepo.get(t.db, jobId)!;
  };
  return { api, post, run, deco, gate };
}

const paramsOf = (ctx: Awaited<ReturnType<typeof mk>>, i = -1) =>
  ctx.deco.sent.at(i)!.body.params as any;
const noHost = (ctx: Awaited<ReturnType<typeof mk>>) => {
  for (const s of ctx.deco.sent) expect(JSON.stringify(s.body)).not.toContain('"host"');
};
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

describe("the panel's own gate", () => {
  it("sends none of the unverified shapes", async () => {
    const ctx = await mk({ asPanel: true, clockMin: 600 });
    const wpsId = ctx.deco.get("WPS_GET").wps_list[0].device_id;
    const tries: [string, unknown][] = [
      [
        "/api/wifi/eco",
        { enabled: true, scheduleMode: "custom", timeBegin: 0, timeEnd: 60, confirm: "eco" },
      ],
      [
        "/api/wifi/schedule",
        {
          enabled: true,
          timeBegin: 1200,
          timeEnd: 1300,
          keep24GhzOn: true,
          confirm: "wifi-schedule",
        },
      ],
      ["/api/wifi/wps", { deviceId: wpsId, action: "start", confirm: "wps" }],
    ];
    for (const [path, body] of tries) {
      const res = await ctx.post(path, body);
      expect(res.status, `${path} ${JSON.stringify(body)}`).toBeGreaterThanOrEqual(400);
    }
    await ctx.gate.settled();
    expect(ctx.deco.sent).toEqual([]);
  });

  it.each([
    ["/api/wifi/guest/local-access", { localAccess: true, acknowledged: true }],
    ["/api/wifi/guest/local-access", { localAccess: false }],
    ["/api/wifi/iot", { enabled: true }],
    ["/api/wifi/iot", { enabled: false }],
    ["/api/wifi/iot", { ssid: "Things", password: "things-pass-1" }],
    [
      "/api/wifi/eco",
      { enabled: true, scheduleMode: "all_day", timeBegin: 0, timeEnd: 60, confirm: "eco" },
    ],
    [
      "/api/wifi/eco",
      { enabled: false, scheduleMode: "all_day", timeBegin: 0, timeEnd: 60, confirm: "eco" },
    ],
  ])("sends %s %j, which the test M4 has taken", async (path, body) => {
    const ctx = await mk({ asPanel: true });
    const job = await ctx.run(path, body);
    expect(job.state, job.error ?? "").toBe("done");
    expect(ctx.deco.sent).toHaveLength(1);
  });

  // The schedule the Deco holds is custom: turning it on is a body never sent to the test M4.
  it("refuses to turn ECO Mode on over a custom time, and still turns it off", async () => {
    const ctx = await mk({ asPanel: true });
    const eco = ctx.deco.get("ECO_MODE_SETTINGS_GET");
    eco.power_mode.schedule_mode = "custom";
    for (const scheduleMode of ["custom", "all_day"]) {
      const res = await ctx.post("/api/wifi/eco", {
        enabled: true,
        scheduleMode,
        timeBegin: eco.power_mode.time_begin,
        timeEnd: eco.power_mode.time_end,
        confirm: "eco",
      });
      await ctx.gate.settled();
      if (res.status === 202) {
        const { jobId } = (await res.json()) as { jobId: number };
        expect(writeJobsRepo.get(t.db, jobId)!.error).toMatch(/edit is below m4-verified/);
      } else expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect(ctx.deco.sent).toEqual([]);
    const off = {
      enabled: false,
      scheduleMode: "custom",
      timeBegin: 0,
      timeEnd: 60,
      confirm: "eco",
    };
    expect((await ctx.run("/api/wifi/eco", off)).state).toBe("done");
  });

  it.each([
    ["a name change while it is on", { ssid: "Things" }, { enable: true }, IOT_ON_REASON],
    ["WPA3", { enabled: true }, { enable_wpa3: true }, IOT_SETUP_REASON],
    ["a VLAN", { enabled: true }, { need_set_vlan: true }, IOT_SETUP_REASON],
    ["another security", { ssid: "Things" }, { encryption_mode: "wpa3" }, IOT_SETUP_REASON],
  ])("refuses IoT: %s", async (_, body, change, reason) => {
    const ctx = await mk({ asPanel: true });
    for (const b of BANDS) Object.assign(ctx.deco.get("WIRELESS_GET")[b].iot, change);
    const res = await ctx.post("/api/wifi/iot", body);
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe(reason);
    expect(ctx.deco.sent).toEqual([]);
  });

  it.each([
    ["5 GHz is on", { enable: true }, IOT_5GHZ_REASON, false],
    ["the names differ", { ssid: b64("Other") }, IOT_BANDS_REASON, true],
  ])("refuses to turn IoT on while %s", async (_, change, reason, differs) => {
    const ctx = await mk({ asPanel: true });
    Object.assign(ctx.deco.get("WIRELESS_GET").band5_1.iot, change);
    const res = await ctx.post("/api/wifi/iot", { enabled: true });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe(reason);
    const view = wifiViewSchema.parse(await (await ctx.api("/api/wifi")).json());
    expect(view.iot?.bandsDiffer).toBe(differs);
    expect(ctx.deco.sent).toEqual([]);
  });

  it("refuses local access while the two bands differ, and says so in the view", async () => {
    const ctx = await mk({ asPanel: true });
    ctx.deco.get("WIRELESS_GET").band5_1.guest.host_isolation = false;
    const res = await ctx.post("/api/wifi/guest/local-access", { localAccess: false });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe(GUEST_ACCESS_DIFFERS_REASON);
    const view = wifiViewSchema.parse(await (await ctx.api("/api/wifi")).json());
    expect(view.guest.accessDiffers).toBe(true);
    expect(ctx.deco.sent).toEqual([]);
  });

  it.each(["band2_4", "band5_1"] as const)(
    "refuses local access while the Guest Network is on (%s)",
    async (band) => {
      const ctx = await mk({ asPanel: true });
      ctx.deco.get("WIRELESS_GET")[band].guest.enable = true;
      const res = await ctx.post("/api/wifi/guest/local-access", { localAccess: false });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe(GUEST_ON_REASON);
      const view = wifiViewSchema.parse(await (await ctx.api("/api/wifi")).json());
      expect(view.guest.off).toBe(false);
      expect(ctx.deco.sent).toEqual([]);
    },
  );

  it("sends the guest limit, which the test M4 has taken", async () => {
    const ctx = await mk({ asPanel: true });
    const body = { enabled: true, downstreamMbps: 20, upstreamMbps: 5 };
    expect((await ctx.post("/api/wifi/guest/limit", body)).status).toBe(202);
    await ctx.gate.settled();
    expect(ctx.deco.sent).toHaveLength(1);
  });

  it("says in the view which shapes are verified, and reports the current values", async () => {
    const ctx = await mk({ asPanel: true });
    const view = wifiViewSchema.parse(await (await ctx.api("/api/wifi")).json());
    expect(view.verified).toEqual({
      guestAccess: true,
      guestLimit: true,
      iot: true,
    });
    const schedule = await (await ctx.api("/api/wifi/schedule")).json();
    expect(schedule.verified).toEqual({ scheduleOff: false, scheduleOn: false });
    expect(view.guest.localAccess).toBe(false);
    expect(view.guest.limit).toEqual({
      enabled: false,
      downstreamKbps: 102400,
      upstreamKbps: 102400,
    });
    expect(view.iot).toMatchObject({ enabled: false, ssid: "Deco-IoT", asTried: true });
    expect(view.guest.off).toBe(true);
  });
});

describe("guest local access and limit", () => {
  it("local access is one inverted key on both bands, and needs the acknowledgement", async () => {
    const ctx = await mk();
    expect((await ctx.post("/api/wifi/guest/local-access", { localAccess: true })).status).toBe(
      400,
    );
    const job = await ctx.run("/api/wifi/guest/local-access", {
      localAccess: true,
      acknowledged: true,
    });
    expect(job.state).toBe("done");
    expect(paramsOf(ctx)).toEqual({
      band2_4: { guest: { host_isolation: false } },
      band5_1: { guest: { host_isolation: false } },
    });
    noHost(ctx);
  });

  it("the limit goes in the app's form; a speed not given is written back as read", async () => {
    const ctx = await mk();
    const job = await ctx.run("/api/wifi/guest/limit", { enabled: true, upstreamMbps: 5 });
    expect(job.state, job.error ?? "").toBe("done");
    expect(paramsOf(ctx).band2_4.guest).toEqual({
      ssid: ctx.deco.get("WIRELESS_GET").band2_4.guest.ssid,
      password: b64(GUEST_PASS),
      enable: false,
      encryption_mode: "wpa2",
      vlan_id: 591,
      bandwidth_limit: { enable: true, downstream_bandwidth: 102400, upstream_bandwidth: 5000 },
    });
    noHost(ctx);
    // the guest password is re-sent but never stored on the job or audit rows
    for (const text of [
      job.requestJson,
      job.expectedJson,
      await (await ctx.api("/api/audit")).text(),
    ]) {
      expect(text).not.toContain(b64(GUEST_PASS));
    }
  });

  it("refuses a limit while the Guest Network is on, and says why", async () => {
    const ctx = await mk();
    ctx.deco.get("WIRELESS_GET").band2_4.guest.enable = true;
    const res = await ctx.post("/api/wifi/guest/limit", { enabled: true, upstreamMbps: 5 });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await errorOf(res)).toBe(GUEST_ON_REASON);
    expect(ctx.deco.sent).toEqual([]);
  });

  it.each([
    ["access_duration", "14400"],
    ["host_isolation", false],
  ])("fails a limit write after which guest %s changed, and stops", async (key, value) => {
    const ctx = await mk({
      after: (get) => {
        const w = get("WIRELESS_GET");
        w.band5_1.guest[key] = value;
        w.band5_1.guest.remain_time = 7;
      },
    });
    const job = await ctx.run("/api/wifi/guest/limit", { enabled: true, upstreamMbps: 5 });
    expect(job.state).toBe("failed");
    expect(job.error).toContain(`unexpected change in band5_1.guest.${key}`);
    expect(ctx.gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("does not take a ticking remain_time for a change", async () => {
    const ctx = await mk({
      after: (get) => (get("WIRELESS_GET").band5_1.guest.remain_time = 7),
    });
    const job = await ctx.run("/api/wifi/guest/limit", { enabled: true, upstreamMbps: 5 });
    expect(job.state, job.error ?? "").toBe("done");
  });

  it("refuses speeds outside 1 to 1000 Mbps", async () => {
    const ctx = await mk();
    for (const downstreamMbps of [0, 1001, 1.5]) {
      expect(
        (await ctx.post("/api/wifi/guest/limit", { enabled: true, downstreamMbps })).status,
      ).toBe(400);
    }
    expect(ctx.deco.sent).toEqual([]);
  });
});

describe("IoT Network", () => {
  it("the switch turns on 2.4 GHz only and off both bands, always with the whole object", async () => {
    const ctx = await mk();
    expect((await ctx.run("/api/wifi/iot", { enabled: true })).state).toBe("done");
    expect(Object.keys(paramsOf(ctx))).toEqual(["band2_4"]);
    expect(paramsOf(ctx).band2_4.iot).toEqual({
      enable: true,
      ssid: b64("Deco-IoT"),
      password: b64(IOT_PASS),
      encryption_mode: "wpa2",
      enable_wpa3: false,
      need_set_vlan: false,
    });
    expect((await ctx.run("/api/wifi/iot", { enabled: false })).state).toBe("done");
    expect(Object.keys(paramsOf(ctx))).toEqual(["band2_4", "band5_1"]);
    expect(paramsOf(ctx).band5_1.iot.enable).toBe(false);
    noHost(ctx);
  });

  it("keeps the IoT password out of job rows, audit rows and views", async () => {
    const ctx = await mk();
    const job = await ctx.run("/api/wifi/iot", { ssid: "Things", password: "things-pass-1" });
    expect(job.state, job.error ?? "").toBe("done");
    expect(paramsOf(ctx).band5_1.iot.password).toBe(b64("things-pass-1"));
    const texts = [
      JSON.stringify(job),
      await (await ctx.api(`/api/jobs/${job.id}`)).text(),
      await (await ctx.api("/api/audit")).text(),
      await (await ctx.api("/api/wifi")).text(),
    ];
    for (const text of texts) {
      for (const secret of [IOT_PASS, "things-pass-1"]) {
        expect(text).not.toContain(secret);
        expect(text).not.toContain(b64(secret));
      }
    }
    expect(ctx.gate.heldSecretBodies()).toBe(0);
  });

  it("fails when the password does not read back, although the row never held it", async () => {
    const ctx = await mk({
      after: (get) => {
        for (const b of BANDS) get("WIRELESS_GET")[b].iot.password = b64("something-else-1");
      },
    });
    const job = await ctx.run("/api/wifi/iot", { password: "things-pass-1" });
    expect(job.state).toBe("failed");
    expect(job.error).toContain("password");
    expect(job.error).not.toContain("things-pass-1");
  });

  it("refuses the main or Guest Network's name", async () => {
    const ctx = await mk();
    for (const ssid of ["Deco-Main", "Deco-Guest"]) {
      const res = await ctx.post("/api/wifi/iot", { ssid });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatch(/name of its own/);
    }
    expect(ctx.deco.sent).toEqual([]);
  });

  it("a main band switch that moves fails the job, stops writes and undoes only the IoT change", async () => {
    let once = true;
    const ctx = await mk({
      after: (get) => {
        // a 2.4 GHz that was off, turned on by the write
        if (once) get("WIRELESS_GET").band2_4.host.enable = true;
        once = false;
      },
    });
    const job = await ctx.run("/api/wifi/iot", { enabled: true });
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/band2_4.*put back/);
    expect(policyRepo.stopped(t.db)?.reason).toMatch(/band2_4/);
    expect(ctx.deco.sent).toHaveLength(2);
    expect(paramsOf(ctx).band2_4).toEqual({
      iot: expect.objectContaining({ enable: false, password: b64(IOT_PASS) }),
    });
    expect(Object.keys(paramsOf(ctx).band5_1)).toEqual(["iot"]);
    noHost(ctx);
  });
});

describe("main network switches after a write", () => {
  const hosts = (get: (n: string) => any) => get("WIRELESS_GET").band5_1;

  it("a switch that stays unreadable ends as could-not-verify, with nothing re-sent", async () => {
    const ctx = await mk({
      after: (get) => {
        delete hosts(get).host;
      },
    });
    const job = await ctx.run("/api/wifi/iot", { enabled: true });
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/could not.*cannot be read on band5_1; nothing was re-sent/i);
    expect(policyRepo.stopped(t.db)).toBeDefined();
    expect(ctx.deco.sent).toHaveLength(1);
  });

  it("a change that is gone on the second read does not count", async () => {
    let reads = -1;
    const ctx = await mk({ after: () => void (reads = 0) });
    const read = ctx.deco.port.read.bind(ctx.deco.port);
    ctx.deco.port.read = async (name, opts) => {
      const v = (await read(name, opts)) as any;
      if (name === "WIRELESS_GET" && reads >= 0 && reads++ === 0) v.band5_1.host.enable = false;
      return v;
    };
    const job = await ctx.run("/api/wifi/iot", { enabled: true });
    expect(job.state, job.error ?? "").toBe("done");
    expect(reads).toBeGreaterThan(1);
  });

  // Job 97 sent 2.4 GHz alone and only turned it on; both bands together only ever went off.
  it("never undoes an IoT off with a body that was not tried", async () => {
    let once = true;
    const ctx = await mk({
      after: (get) => {
        if (once) get("WIRELESS_GET").band2_4.host.enable = true;
        once = false;
      },
    });
    ctx.deco.get("WIRELESS_GET").band2_4.iot.enable = true;
    const job = await ctx.run("/api/wifi/iot", { enabled: false });
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/band2_4.*not put back.*nothing was re-sent/);
    expect(policyRepo.stopped(t.db)?.reason).toMatch(/band2_4/);
    expect(ctx.deco.sent).toHaveLength(1);
  });

  it("puts a guest change back when the body was tried", async () => {
    let once = true;
    const ctx = await mk({
      after: (get) => {
        if (once) get("WIRELESS_GET").band2_4.host.enable = true;
        once = false;
      },
    });
    const job = await ctx.run("/api/wifi/guest", { enabled: true });
    expect(job.error).toMatch(/what this write set was put back/);
    expect(ctx.deco.sent).toHaveLength(2);
    expect(paramsOf(ctx).band2_4.guest).toEqual({ enable: false });
  });

  it("says when what was sent back does not read as before", async () => {
    const ctx = await mk({
      after: (get) => {
        get("WIRELESS_GET").band2_4.host.enable = true;
        get("WIRELESS_GET").band2_4.iot.enable = true;
      },
    });
    const job = await ctx.run("/api/wifi/iot", { enabled: true });
    expect(job.error).toMatch(/does not read as before/);
    expect(ctx.deco.sent).toHaveLength(2);
  });

  it("puts a guest access_duration back as a number", () => {
    const params = wirelessUndoParams(
      { band2_4: { guest: { access_duration: 3600 } } },
      { band2_4: { guest: { access_duration: "-1" } } },
    );
    expect(params).toEqual({ band2_4: { guest: { access_duration: -1 } } });
  });
});

describe("ECO Mode", () => {
  it.each([undefined, "", "wifi", "ECO"])("sends nothing with the word %j", async (confirm) => {
    const ctx = await mk({ asPanel: true });
    for (const enabled of [true, false]) {
      const res = await ctx.post("/api/wifi/eco", {
        enabled,
        scheduleMode: "all_day",
        timeBegin: 0,
        timeEnd: 60,
        confirm,
      });
      expect(res.status).toBe(400);
    }
    // The gate itself, not only the route's schema. A body it would otherwise take: the fixture
    // reads has_set_eco_mode false, which the shape check refuses before the word.
    expect(() =>
      ctx.gate.submit({
        area: "eco",
        write: "ECO_MODE_SETTINGS_SET",
        read: "ECO_MODE_SETTINGS_GET",
        body: {
          operation: "set",
          params: { ...ctx.deco.get("ECO_MODE_SETTINGS_GET"), has_set_eco_mode: true },
        },
        paths: ["enable"],
        confirm,
      }),
    ).toThrow(/confirmation word "eco"/);
    await ctx.gate.settled();
    expect(ctx.deco.sent).toEqual([]);
  });

  it("writes the whole object with low_power and verifies the power_mode keys only", async () => {
    const ctx = await mk({
      // the Deco keeps its own has_set_eco_mode: not a failure
      after: (get) => void (get("ECO_MODE_SETTINGS_GET").has_set_eco_mode = false),
    });
    const job = await ctx.run("/api/wifi/eco", {
      enabled: true,
      scheduleMode: "custom",
      timeBegin: 1380,
      timeEnd: 360,
      confirm: "eco",
    });
    expect(job.state, job.error ?? "").toBe("done");
    expect(paramsOf(ctx)).toEqual({
      enable: true,
      has_set_eco_mode: true,
      power_mode: { type: "low_power", schedule_mode: "custom", time_begin: 1380, time_end: 360 },
      duration: { eco_mode_duration: 0, led_control_duration: 0, wifi_schedule_duration: 0 },
    });
  });
});

// The route builds its body from a read that may be cached (a post-write lockout): the next
// read of `name` is made stale, so the gate's own fresh read differs.
function staleOnce(ctx: Awaited<ReturnType<typeof mk>>, name: string, change: (v: any) => void) {
  const read = ctx.deco.port.read.bind(ctx.deco.port);
  let left = 1;
  ctx.deco.port.read = async (n, opts) => {
    const value = structuredClone((await read(n, opts)) as any);
    if (n === name && left-- > 0) change(value);
    return value;
  };
}

describe("a body built from a stale read", () => {
  it.each([
    [
      "/api/wifi/eco",
      { enabled: false, scheduleMode: "all_day", timeBegin: 0, timeEnd: 60, confirm: "eco" },
      "ECO_MODE_SETTINGS_GET",
      (v: any): void => void (v.power_mode.type = "another"),
    ],
    [
      "/api/wifi/schedule",
      { enabled: false, timeBegin: 1, timeEnd: 2, keep24GhzOn: true, confirm: "wifi-schedule" },
      "WIFI_SCHEDULE_SETTINGS_GET",
      (v: any): void => void (v.time_begin += 7),
    ],
  ])("%s: nothing is sent when a copied setting moved", async (path, body, read, change) => {
    const ctx = await mk({ clockMin: 600 });
    staleOnce(ctx, read, change);
    const job = await ctx.run(path, body);
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/no longer holds .*; nothing sent/);
    expect(ctx.deco.sent).toEqual([]);
  });
});

describe("Wi-Fi Schedule guards", () => {
  const body = {
    enabled: true,
    timeBegin: 1200,
    timeEnd: 1300,
    keep24GhzOn: true,
    confirm: "wifi-schedule",
  };
  const refused = async (opts: Opts, req = body) => {
    const ctx = await mk(opts);
    const job = await ctx.run("/api/wifi/schedule", req);
    expect(job.state).toBe("failed");
    expect(ctx.deco.sent).toEqual([]);
    return job.error ?? "";
  };

  it("sends when the host is wired to the main Deco and the window is far off", async () => {
    const ctx = await mk({ clockMin: 600 });
    const job = await ctx.run("/api/wifi/schedule", body);
    expect(job.state, job.error ?? "").toBe("done");
  });

  it("needs its own word", async () => {
    const ctx = await mk({ clockMin: 600 });
    expect((await ctx.post("/api/wifi/schedule", { ...body, confirm: "wifi" })).status).toBe(400);
    expect(ctx.deco.sent).toEqual([]);
  });

  it("refuses when the Deco's clock cannot be read", async () => {
    expect(await refused({})).toMatch(/clock cannot be read/);
  });

  it("refuses a host that is not wired to the main Deco, or cannot be told", async () => {
    for (const panel of ["wireless", "wired-satellite"] as const) {
      expect(await refused({ clockMin: 600, panel })).toMatch(/not wired to the main/);
    }
    expect(await refused({ clockMin: 600, panel: "absent" })).toMatch(/cannot tell/);
  });

  it("refuses a window that is active now or starts within the margin", async () => {
    expect(await refused({ clockMin: 1250 })).toMatch(/current time/);
    expect(await refused({ clockMin: 1141 })).toMatch(/starts in 59 minutes/);
    // across midnight
    expect(await refused({ clockMin: 30 }, { ...body, timeBegin: 1380, timeEnd: 360 })).toMatch(
      /current time/,
    );
    expect(await refused({ clockMin: 1410 }, { ...body, timeBegin: 10, timeEnd: 360 })).toMatch(
      /starts in 40 minutes/,
    );
  });

  it("refuses begin == end when turning on, and always lets it be turned off", async () => {
    const ctx = await mk({ panel: "wireless" });
    expect((await ctx.post("/api/wifi/schedule", { ...body, timeEnd: 1200 })).status).toBe(400);
    Object.assign(ctx.deco.get("WIFI_SCHEDULE_SETTINGS_GET"), {
      enable: true,
      time_begin: 5,
      time_end: 5,
    });
    const job = await ctx.run("/api/wifi/schedule", { ...body, enabled: false });
    expect(job.state, job.error ?? "").toBe("done");
  });

  // Job 43 never proved the body the panel builds (has_set_wifi_schedule true).
  it("the panel's gate sends no schedule write: neither turn-off nor the write-back", async () => {
    const ctx = await mk({ asPanel: true });
    for (const on of [true, false]) {
      ctx.deco.get("WIFI_SCHEDULE_SETTINGS_GET").enable = on;
      const res = await ctx.post("/api/wifi/schedule", { ...body, enabled: false });
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toMatch(/below m4-verified/);
    }
    await ctx.gate.settled();
    expect(ctx.deco.sent).toEqual([]);
  });

  it("stops writes when a main band switch moved, and re-sends nothing", async () => {
    for (const [path, req] of [
      ["/api/wifi/schedule", body],
      [
        "/api/wifi/eco",
        { enabled: true, scheduleMode: "all_day", timeBegin: 0, timeEnd: 60, confirm: "eco" },
      ],
    ] as const) {
      const ctx = await mk({
        clockMin: 600,
        after: (get) => void (get("WIRELESS_GET").band5_1.host.enable = false),
      });
      const job = await ctx.run(path, req);
      expect(job.state).toBe("failed");
      expect(job.error).toMatch(/changed on band5_1.*nothing was re-sent/);
      expect(policyRepo.stopped(t.db)).toBeDefined();
      expect(ctx.deco.sent).toHaveLength(1);
      policyRepo.clear(t.db);
    }
  });
});

describe("WPS", () => {
  const start = (ctx: Awaited<ReturnType<typeof mk>>) => ({
    deviceId: ctx.deco.get("WPS_GET").wps_list[0].device_id as string,
    action: "start",
    confirm: "wps",
  });

  it("is refused while its opcode is not enabled", async () => {
    const ctx = await mk({ guardedWps: false });
    const res = await ctx.post("/api/wifi/wps", start(ctx));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await errorOf(res)).toMatch(/guarded/);
    expect(ctx.deco.sent).toEqual([]);
  });

  it("starts and stops one Deco with its word", async () => {
    const ctx = await mk();
    expect((await ctx.post("/api/wifi/wps", { ...start(ctx), confirm: "" })).status).toBe(400);
    const req = start(ctx);
    expect((await ctx.run("/api/wifi/wps", req)).state).toBe("done");
    expect(paramsOf(ctx)).toEqual({
      wps_list: [
        {
          device_id: req.deviceId,
          wps_state: "scanning",
          remaing_time: 120,
          client_accessed: false,
          last_error_code: 0,
        },
      ],
    });
    // one at a time
    expect(await errorOf(await ctx.post("/api/wifi/wps", req))).toMatch(/already running/);
    expect((await ctx.run("/api/wifi/wps", { ...req, action: "stop" })).state).toBe("done");
    expect(ctx.deco.sent).toHaveLength(2);
  });

  it("is not offered for a hidden network, and a write that did not start is not re-sent", async () => {
    const hidden = await mk();
    for (const b of BANDS) hidden.deco.get("WIRELESS_GET")[b].host.enable_hide_ssid = true;
    expect(await errorOf(await hidden.post("/api/wifi/wps", start(hidden)))).toMatch(/hidden/);

    const ctx = await mk({
      after: (get) => {
        for (const n of get("WPS_GET").wps_list) n.wps_state = "idle";
      },
    });
    const job = await ctx.run("/api/wifi/wps", start(ctx));
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/scanning/);
    expect(ctx.deco.sent).toHaveLength(1);
  });
});
