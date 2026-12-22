// /api/nodes, /api/led and /api/reboot-schedule over the app, the gate and an in-memory Deco.
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { REGISTRY, getEntry } from "../../deco/registry.ts";
import { createGate, type Gate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
const MAIN = "DEC0DE0000000000000000000000000000000001";
const SATELLITE = "DEC0DE0000000000000000000000000000000004";
const readName = (opcode: number) =>
  REGISTRY.find((e) => e.kind === "read" && e.opcode === opcode)!.name;

// An in-memory Deco on the fake Deco's own appliers, so a write really changes its read.
function memoryDeco(
  initial: Record<string, unknown> = {},
  rewrite: Record<string, (p: any) => any> = {},
) {
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const get = (name: string) => {
    if (!state.has(name)) {
      state.set(name, structuredClone(initial[name] ?? fixtures.reads.get(getEntry(name)!.opcode)));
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
      const applier = WRITE_APPLIERS[getEntry(name)!.opcode];
      if (!applier) {
        // AUTO_LED_SET echoes the whole read.
        state.set("AUTO_LED_GET", structuredClone(body.params));
        return;
      }
      const target = readName(applier.read);
      state.set(
        target,
        applier.apply(
          structuredClone(get(target)),
          (rewrite[name] ?? ((p) => p))(structuredClone(body.params)),
        ),
      );
    },
  };
  return { port, sent, get };
}

let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
beforeEach(() => {
  t = makeTempDb();
  restoreLimits = overrideLimits({
    postWriteLockoutMs: 100,
    lockNeverClosedCutoffMs: 10,
    lockedPortProbeGapMs: 5,
    minRequestGapMs: 0,
    rebootWatchPollMs: 5,
    rebootSettleMs: 20,
    rebootWatchMaxMs: 500,
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

// "prod" is what the app builds; "open" lets unverified writes through, like a live script.
async function mk(opts: { gate?: "prod" | "open"; initial?: Record<string, unknown> } = {}) {
  const deco = memoryDeco(opts.initial);
  const session = stubSession();
  const open = opts.gate !== "prod";
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas: ["led", "nodes", "reboot", "reboot-schedule"],
    allowUnverified: open,
  });
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: deco.port,
    session,
    gate: gate as Gate,
  });
  const api = authed(app, await login(app));
  return { api, deco, gate };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];
const json = async (api: Api, path: string) => (await api(path)).json() as Promise<any>;
const post = (api: Api, path: string, body: unknown) => api(path, { method: "POST", body });
async function done(res: Response) {
  expect(res.status).toBe(202);
  const { jobId } = (await res.json()) as { jobId: number };
  for (let i = 0; i < 400; i++) {
    const job = writeJobsRepo.get(t.db, jobId)!;
    if (job.state === "done" || job.state === "failed" || job.state === "restored") return job;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("the job did not settle");
}
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

const LED = { enable: true, enable_night_mode: false, time_end: 420, time_begin: 1320 };
const weekly = { enabled: true, mode: "every_week", day: 6, time: 240 };

describe("a Reboot Schedule built from a stale read", () => {
  it("is not sent when what the read showed has moved", async () => {
    const { api, deco } = await mk();
    const read = deco.port.read.bind(deco.port);
    let left = 1;
    deco.port.read = async (name, opts) => {
      const value = structuredClone((await read(name, opts)) as any);
      // The route's read, as a cache would still have it.
      if (name === "REBOOT_SCHEDULE_GET" && left-- > 0) value.setting.time += 7;
      return value;
    };
    const res = await post(api, "/api/reboot-schedule/save", {
      settings: weekly,
      confirm: "reboot",
    });
    const job = await done(res);
    expect(job).toMatchObject({ state: "failed", error: expect.stringContaining("nothing sent") });
    expect(deco.sent).toEqual([]);
  });
});

describe("what the panel may send", () => {
  it("sends Location and one satellite's reboot, and shows the schedule as read-only", async () => {
    const { api, deco } = await mk({ gate: "prod" });
    const nodes = await json(api, "/api/nodes");
    expect(nodes.writable).toMatchObject({ ok: true });
    expect(nodes.reboot).toMatchObject({ ok: true });
    expect(nodes.nodes.map((n: any) => [n.role, n.name, n.location, n.online])).toEqual([
      ["main", "Bedroom", "bedroom", true],
      ["satellite", "Master Bedroom", "master_bedroom", true],
    ]);
    const schedule = await json(api, "/api/reboot-schedule");
    expect(schedule).toMatchObject({ enabled: false, mode: "every_day", time: 180 });
    expect(schedule.writable.ok).toBe(false);
    for (const [path, body] of [
      ["/api/nodes/reboot", { ids: [MAIN], confirm: "reboot" }],
      ["/api/nodes/reboot", { ids: [MAIN, SATELLITE], confirm: "reboot" }],
      ["/api/reboot-schedule/save", { settings: weekly, confirm: "reboot" }],
    ] as const) {
      const res = await post(api, path, body);
      expect(res.status, path).toBe(409);
    }
    expect(deco.sent).toEqual([]);
    const location = { id: SATELLITE, location: "office" };
    expect((await done(await post(api, "/api/nodes/location", location))).state).toBe("done");
    const reboot = { ids: [SATELLITE], confirm: "reboot" };
    expect((await done(await post(api, "/api/nodes/reboot", reboot))).state).toBe("done");
    expect(deco.sent.map((w) => w.name)).toEqual(["NICKNAME_SET", "DEVICE_LIST_REBOOT"]);
  });

  it("LED Control: only the night switch between Always On and Scheduled Off", async () => {
    const { api, deco } = await mk({ gate: "prod", initial: { AUTO_LED_GET: LED } });
    const led = await json(api, "/api/led");
    expect(led).toMatchObject({ mode: "on", timeBegin: 1320, timeEnd: 420 });
    expect(led.allowed).toEqual({ on: false, off: false, scheduled: true });
    const off = await post(api, "/api/led/save", { mode: "off" });
    expect(off.status).toBe(409);
    expect(await errorOf(off)).toMatch(/Not verified on this Deco yet/);
    expect(deco.sent).toEqual([]);

    const job = await done(await post(api, "/api/led/save", { mode: "scheduled" }));
    expect(job.error).toBeNull();
    expect(job.state).toBe("done");
    expect(deco.sent).toEqual([
      {
        name: "AUTO_LED_SET",
        body: { operation: "set", params: { ...LED, enable_night_mode: true } },
      },
    ]);
  });

  it("LED that is Always Off cannot be switched on from the panel", async () => {
    const { api, deco } = await mk({
      gate: "prod",
      initial: { AUTO_LED_GET: { ...LED, enable: false } },
    });
    expect((await json(api, "/api/led")).allowed).toEqual({
      on: false,
      off: false,
      scheduled: false,
    });
    expect((await post(api, "/api/led/save", { mode: "on" })).status).toBe(409);
    expect(deco.sent).toEqual([]);
  });
});

describe("with the grades and the guarded tier open", () => {
  it("sends a preset without custom_nickname, and refuses a typed name", async () => {
    const { api, deco } = await mk();
    expect(
      (await done(await post(api, "/api/nodes/location", { id: SATELLITE, location: "office" })))
        .error,
    ).toBeNull();
    const custom = { id: SATELLITE, location: "custom", name: "Loft" };
    expect((await post(api, "/api/nodes/location", custom)).status).toBe(400);
    expect(deco.sent.map((s) => s.body.params)).toEqual([
      { device_id: SATELLITE, nickname: "office" },
    ]);
    const nodes = await json(api, "/api/nodes");
    expect(nodes.nodes[1]).toMatchObject({ location: "office" });
  });

  it("refuses a preset the protocol notes do not prove, and an unknown Deco", async () => {
    const { api, deco } = await mk();
    expect(
      (await post(api, "/api/nodes/location", { id: SATELLITE, location: "garage" })).status,
    ).toBe(400);
    expect(
      (await post(api, "/api/nodes/location", { id: "nope", location: "office" })).status,
    ).toBe(404);
    expect(deco.sent).toEqual([]);
  });

  it("shows a name set in the Deco app and never changes it", async () => {
    const list = structuredClone(fixtures.reads.get(0x400f)) as any;
    Object.assign(list.device_list[1], { nickname: "custom", custom_nickname: "TG9mdA==" });
    const { api, deco } = await mk({ initial: { DEVICE_LIST_GET: list } });
    expect((await json(api, "/api/nodes")).nodes[1]).toMatchObject({ name: "Loft" });
    const res = await post(api, "/api/nodes/location", { id: SATELLITE, location: "office" });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatch(/put the current location back/);
    expect(deco.sent).toEqual([]);
  });

  it("reboot needs the word and sends the device list once", async () => {
    const { api, deco } = await mk();
    const wrong = await post(api, "/api/nodes/reboot", { ids: [SATELLITE], confirm: "yes" });
    expect(wrong.status).toBe(400);
    expect(deco.sent).toEqual([]);
    for (const ids of [[MAIN], [MAIN, SATELLITE]]) {
      const res = await post(api, "/api/nodes/reboot", { ids, confirm: "reboot" });
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toMatch(/Use the Deco app/);
    }
    expect(deco.sent).toEqual([]);
    const job = await done(
      await post(api, "/api/nodes/reboot", { ids: [SATELLITE], confirm: "reboot" }),
    );
    expect(job.state).toBe("done");
    expect(deco.sent).toEqual([
      {
        name: "DEVICE_LIST_REBOOT",
        body: { operation: "reboot", params: { device_list: [{ device_id: SATELLITE }] } },
      },
    ]);
  });

  it("refuses a location change whose undo the gate would not send", async () => {
    const list = structuredClone(fixtures.reads.get(0x400f)) as any;
    list.device_list[1].nickname = "garage";
    const { api, deco } = await mk({ initial: { DEVICE_LIST_GET: list } });
    const res = await post(api, "/api/nodes/location", { id: SATELLITE, location: "office" });
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatch(/put the current location back/);
    expect(deco.sent).toEqual([]);
  });

  it("fails an LED change when a key it sent reads back different", async () => {
    const { api, deco } = await mk({ initial: { AUTO_LED_GET: LED } });
    const write = deco.port.write.bind(deco.port);
    deco.port.write = async (name, body, opts) => {
      const params = { ...(body.params as object), time_end: 1 };
      await write(name, { ...body, params }, opts);
    };
    const job = await done(await post(api, "/api/led/save", { mode: "scheduled" }));
    expect(job.state).not.toBe("done");
  });

  it("saves the Reboot Schedule behind the word", async () => {
    const { api, deco } = await mk();
    const wrong = await post(api, "/api/reboot-schedule/save", { settings: weekly, confirm: "x" });
    expect(wrong.status).toBe(400);
    const job = await done(
      await post(api, "/api/reboot-schedule/save", { settings: weekly, confirm: "reboot" }),
    );
    expect(job.state).toBe("done");
    expect(deco.sent.map((s) => s.body)).toEqual([
      {
        operation: "set",
        params: { enable: true, setting: { mode: "every_week", time: 240, day: 6 } },
      },
    ]);
    expect(await json(api, "/api/reboot-schedule")).toMatchObject(weekly);
  });
});
