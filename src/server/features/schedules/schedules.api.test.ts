import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { schedulesViewSchema } from "../../../shared/schemas/schedules.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { macHash } from "../../repos/deviceMetaRepo.ts";
import { limits } from "../../limits.ts";
import { schedulesRepo } from "../../repos/schedulesRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { testDeco } from "../../testing/scheduleDeco.ts";

const PHONE = "MAC-00000014";
const HOST_IP = "192.168.68.2";

let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
beforeEach(() => {
  t = makeTempDb();
  restore = overrideLimits({ minRequestGapMs: 0 });
});
afterEach(() => {
  restore();
  t.cleanup();
});

async function mk(
  opts: { live?: boolean; writes?: string; arpMac?: string; hostMacs?: readonly string[] } = {},
) {
  const deco = testDeco(t.db, [], WRITE_APPLIERS);
  const env = await panelEnv({ DECO_WRITES: opts.writes ?? "wifi,clients" });
  // "live" is only the flag: the Deco behind the app is still the in-memory one.
  const app = createApp(
    { ...env, ...(opts.live && { DECO_MODE: "live" as const }) },
    {
      db: t.db,
      port: deco.port,
      session: stubSession(),
      gate: deco.gate,
      hostIdentity: () => ({ macs: new Set(opts.hostMacs), ips: new Set([HOST_IP]) }),
      requestIp: () => "127.0.0.1",
      neighbourMac: () => opts.arpMac,
    },
  );
  return { app, deco, api: authed(app, await login(app)) };
}

const guest = { action: "guest_off", days: [6, 0], time: 1380 };
const block = { action: "block", mac: PHONE, days: [0], time: 1320 };

describe("/api/schedules", () => {
  it("needs a session", async () => {
    const { app } = await mk();
    for (const path of ["/api/schedules", "/api/schedules/1/delete"]) {
      const method = path.endsWith("delete") ? "POST" : "GET";
      const res = await app.request(path, { method, headers: { "x-deco-panel": "1" } });
      expect([401, 403]).toContain(res.status);
    }
  });

  it("saves, edits, switches and deletes without sending anything", async () => {
    const { api, deco } = await mk();
    const res = await api("/api/schedules", { method: "POST", body: guest });
    expect(res.status).toBe(201);
    const view = schedulesViewSchema.parse(await res.json());
    const [s] = view.schedules;
    expect(s).toMatchObject({ days: [0, 6], time: 1380, zone: view.zone, areaOn: true });
    expect(s!.nextRunAt).toBeGreaterThan(Date.now());

    const edited = await api(`/api/schedules/${s!.id}`, {
      method: "PUT",
      body: { ...block, days: [2] },
    });
    expect(edited.status).toBe(200);
    const row = schedulesRepo.get(t.db, s!.id)!;
    expect(row).toMatchObject({ action: "block", targetHash: macHash(PHONE), revision: 1 });
    // The address is kept only as a hash, and the hash is never served.
    expect(JSON.stringify(row)).not.toContain(PHONE);
    expect(await (await api("/api/schedules")).text()).not.toContain(row.targetHash);
    // An edit without a device keeps the one chosen.
    const { mac: _mac, ...noMac } = block;
    expect((await api(`/api/schedules/${s!.id}`, { method: "PUT", body: noMac })).status).toBe(200);
    expect(schedulesRepo.get(t.db, s!.id)!.targetHash).toBe(macHash(PHONE));

    const off = await api(`/api/schedules/${s!.id}/enabled`, {
      method: "POST",
      body: { enabled: false },
    });
    expect(schedulesViewSchema.parse(await off.json()).schedules[0]!.nextRunAt).toBeNull();
    await api(`/api/schedules/${s!.id}/delete`, { method: "POST" });
    expect(schedulesRepo.list(t.db)).toEqual([]);
    expect(deco.sent).toEqual([]);
  });

  it("refuses to save or switch on while the area is off, but lets it be switched off", async () => {
    const on = await mk();
    await on.api("/api/schedules", { method: "POST", body: guest });
    const { api } = await mk({ writes: "off" });
    const res = await api("/api/schedules", { method: "POST", body: guest });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "area_off" });
    const view = schedulesViewSchema.parse(await (await api("/api/schedules")).json());
    expect(view.schedules[0]!.areaOn).toBe(false);
    const toggle = (enabled: boolean) =>
      api(`/api/schedules/${view.schedules[0]!.id}/enabled`, {
        method: "POST",
        body: { enabled },
      });
    expect((await toggle(false)).status).toBe(200);
    expect((await toggle(true)).status).toBe(409);
  });

  it("refuses to block the device in use or the panel host", async () => {
    const real = "AA-BB-CC-DD-EE-14";
    for (const [opts, reason] of [
      [{ arpMac: "aabbccddee14" }, "self"],
      [{ hostMacs: ["aabbccddee14"] }, "panel_host"],
    ] as const) {
      const { api, deco } = await mk(opts);
      deco.get("CLIENT_LIST_GET").client_list.find((c: any) => c.mac === PHONE).mac = real;
      const res = await api("/api/schedules", { method: "POST", body: { ...block, mac: real } });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ reason });
    }
    expect(schedulesRepo.list(t.db)).toEqual([]);
  });

  it("rejects other actions and caps the number of schedules", async () => {
    const { api } = await mk();
    for (const action of ["led_off", "reboot", "main_wifi_off"]) {
      const res = await api("/api/schedules", { method: "POST", body: { ...guest, action } });
      expect(res.status).toBe(400);
    }
    const max = overrideLimits({ scheduleMax: 1 });
    try {
      expect((await api("/api/schedules", { method: "POST", body: guest })).status).toBe(201);
      expect((await api("/api/schedules", { method: "POST", body: guest })).status).toBe(409);
    } finally {
      max();
    }
    expect(limits.scheduleMax).toBeGreaterThan(1);
  });

  it("answers 409 when the schedule moved while the Deco was being read", async () => {
    for (const [path, method, body] of [
      ["", "PUT", block],
      ["/enabled", "POST", { enabled: true }],
    ] as const) {
      const first = await mk();
      const made = await first.api("/api/schedules", { method: "POST", body: block });
      const { id } = schedulesViewSchema.parse(await made.json()).schedules.at(-1)!;
      // A second app over the same database: its read cache is empty, so it waits.
      const { api, deco } = await mk();
      const read = deco.port.read.bind(deco.port);
      deco.port.read = async (name) => {
        // Another request switches it off meanwhile.
        const row = schedulesRepo.get(t.db, id)!;
        if (row.revision === 0) schedulesRepo.revise(t.db, id, 0, { enabled: false });
        return read(name);
      };
      const res = await api(`/api/schedules/${id}${path}`, { method, body });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ reason: "changed" });
      expect(schedulesRepo.get(t.db, id)).toMatchObject({ enabled: false, revision: 1 });
    }
  });

  it("does not switch an off or paused schedule back on when it is edited", async () => {
    const { api } = await mk();
    const made = await api("/api/schedules", { method: "POST", body: guest });
    const { id } = schedulesViewSchema.parse(await made.json()).schedules[0]!;
    schedulesRepo.update(t.db, id, { enabled: false, nextRunAt: null, pausedReason: "Paused." });
    const res = await api(`/api/schedules/${id}`, { method: "PUT", body: guest });
    const [s] = schedulesViewSchema.parse(await res.json()).schedules;
    expect(s).toMatchObject({ enabled: false, nextRunAt: null, pausedReason: "Paused." });
  });

  it("serves the list with an unreadable row, which can only be deleted", async () => {
    const { api } = await mk();
    const made = await api("/api/schedules", { method: "POST", body: guest });
    const { id } = schedulesViewSchema.parse(await made.json()).schedules[0]!;
    schedulesRepo.update(t.db, id, { zone: "Mars/Olympus" });
    const res = await api("/api/schedules");
    expect(res.status).toBe(200);
    const view = schedulesViewSchema.parse(await res.json());
    expect(view.schedules).toEqual([]);
    expect(view.broken).toMatchObject([{ id }]);
    const on = await api(`/api/schedules/${id}/enabled`, {
      method: "POST",
      body: { enabled: true },
    });
    expect(on.status).toBe(409);
    expect((await api(`/api/schedules/${id}/delete`, { method: "POST" })).status).toBe(200);
  });

  it("saves and switches on in live mode, sending nothing", async () => {
    const { api, deco } = await mk({ live: true });
    const made = await api("/api/schedules", { method: "POST", body: guest });
    expect(made.status).toBe(201);
    const { id } = schedulesViewSchema.parse(await made.json()).schedules[0]!;
    const enabled = (on: boolean) =>
      api(`/api/schedules/${id}/enabled`, { method: "POST", body: { enabled: on } });
    expect((await enabled(false)).status).toBe(200);
    expect((await enabled(true)).status).toBe(200);
    expect(deco.sent).toEqual([]);
  });

  it("refuses to save or switch on Guest Network on while it is open or allows local access", async () => {
    const { api, deco } = await mk();
    const on = { ...guest, action: "guest_on" };
    const made = await api("/api/schedules", { method: "POST", body: on });
    expect(made.status).toBe(201);
    const { id } = schedulesViewSchema.parse(await made.json()).schedules[0]!;
    deco.get("WIRELESS_GET").band2_4.guest.host_isolation = false;
    const open = await mk();
    open.deco.get("WIRELESS_GET").band2_4.guest.encryption_mode = "none";
    for (const res of [
      await open.api("/api/schedules", { method: "POST", body: on }),
      await open.api(`/api/schedules/${id}/enabled`, { method: "POST", body: { enabled: true } }),
    ]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ reason: "guest_unsafe" });
    }
    // Turning it off is never held back.
    expect((await open.api("/api/schedules", { method: "POST", body: guest })).status).toBe(201);
    expect(open.deco.sent).toEqual([]);
  });

  it("switches off even if the schedule moved meanwhile", async () => {
    const { api } = await mk();
    const made = await api("/api/schedules", { method: "POST", body: guest });
    const { id } = schedulesViewSchema.parse(await made.json()).schedules[0]!;
    const stale = { ...schedulesRepo.get(t.db, id)!, revision: 99 };
    const spy = vi.spyOn(schedulesRepo, "get").mockReturnValueOnce(stale);
    const res = await api(`/api/schedules/${id}/enabled`, {
      method: "POST",
      body: { enabled: false },
    });
    spy.mockRestore();
    expect(res.status).toBe(200);
    expect(schedulesRepo.get(t.db, id)).toMatchObject({ enabled: false, revision: 1 });
  });
});
