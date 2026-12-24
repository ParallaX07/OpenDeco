import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
const AREAS = ["mac-clone", "wan-port", "iptv"];
const OPEN = new Set([0x4227, 0x4243, 0x420e]);
// The fixture's MACs are redacted placeholders: the list a connected device is picked from.
const FIRST_CLIENT_MAC = "02-AA-BB-CC-DD-01";
const CLIENTS = {
  client_list: [
    { mac: FIRST_CLIENT_MAC, name: "TGFwdG9w", client_type: "pc" },
    { mac: "02-AA-BB-CC-DD-02", name: "UGhvbmU=", client_type: "phone" },
  ],
};

type Opts = {
  // VLAN_SET replaces the vlan object (a Deco that drops iptv_port with the off body).
  replaceVlan?: boolean;
};

// An in-memory Deco on the fake Deco's own appliers (merge or replace per opcode).
function memoryDeco(initial: Record<string, unknown> = {}, opts: Opts = {}) {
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
      const applier = WRITE_APPLIERS[getEntry(name)!.opcode]!;
      const target = [...fixtures.reads.keys()].includes(applier.read)
        ? applier.read
        : applier.read;
      const readName = ["MAC_CLONE_GET", "FIXED_WAN_PORT_GET", "VLAN_GET"].find(
        (n) => getEntry(n)!.opcode === target,
      )!;
      const next = applier.apply(structuredClone(get(readName)), structuredClone(body.params));
      state.set(
        readName,
        name === "VLAN_SET" && opts.replaceVlan
          ? { ...get(readName), vlan: (body.params as { vlan: object }).vlan }
          : next,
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
    rollbackConfirmMs: 5_000,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 30,
    wanReadbackSettleMs: 10,
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

// "prod" is what the app builds (unverified, guarded: everything refused);
// "open" lets the unverified, guarded writes through, like a live script would.
async function mk(
  opts: { gate?: "prod" | "open"; initial?: Record<string, unknown>; deco?: Opts } = {},
) {
  const deco = memoryDeco(opts.initial, opts.deco);
  const session = stubSession();
  const open = (opts.gate ?? "open") === "open";
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas: AREAS,
    allowUnverified: open,
    ...(open && { enabledGuarded: OPEN }),
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
  });
  const app = createApp(await panelEnv(), { db: t.db, port: deco.port, session, gate });
  const api = authed(app, await login(app));
  return { api, deco, gate };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];

const json = async (api: Api, path: string) => (await api(path)).json() as Promise<any>;
const post = (api: Api, path: string, body: unknown) => api(path, { method: "POST", body });
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(fn()).toBe(true);
};
const revert = async (api: Api, jobId: number) =>
  expect((await api(`/api/jobs/${jobId}/revert`, { method: "POST" })).status).toBeLessThan(300);

describe("every Advanced write is refused as not verified by the app's own gate", () => {
  it.each([
    [
      "/api/mac-clone",
      { settings: { enable: false, cloneMode: "custom", mac: "" }, confirm: "mac-clone" },
    ],
    ["/api/wan-port", { mode: "auto", confirm: "wan-port" }],
    ["/api/iptv", { action: "off", confirm: "iptv" }],
  ])("%s", async (path, body) => {
    const { api, deco } = await mk({ gate: "prod" });
    const v = await json(api, path);
    expect(v.writable).toEqual({ ok: false, reason: "Not verified on this Deco yet" });
    const res = await post(api, `${path}/save`, { ...body, version: v.version });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /Not verified on this Deco yet/,
    );
    expect(deco.sent).toHaveLength(0);
  });
});

describe("MAC Clone", () => {
  const save = (api: Api, version: string, settings: object, confirm = "mac-clone") =>
    post(api, "/api/mac-clone/save", { settings, version, confirm });
  const custom = { enable: true, cloneMode: "custom", mac: "aa:bb:cc:dd:ee:ff" };

  it("turns on with the app's body, verifies it, and Revert sends {enable:false}", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/mac-clone");
    const res = await save(api, v.version, custom);
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => deco.sent.length === 1);
    expect(deco.sent[0]).toEqual({
      name: "MAC_CLONE_SET",
      body: {
        operation: "set",
        params: { enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" },
      },
    });
    await gate.settled();
    expect(await json(api, `/api/jobs/${jobId}`)).toMatchObject({
      state: "done",
      rollback: { state: "pending" },
    });
    await revert(api, jobId);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({ enable: false });
    expect(deco.get("MAC_CLONE_GET").enable).toBe(false);
  });

  it("an undo is refused when the app changed the MAC during the watch", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/mac-clone");
    const { jobId } = (await (await save(api, v.version, custom)).json()) as { jobId: number };
    await gate.settled();
    deco.get("MAC_CLONE_GET").mac = "11-22-33-44-55-66";
    await revert(api, jobId);
    await new Promise((r) => setTimeout(r, 150));
    expect(deco.sent).toHaveLength(1);
    expect(deco.get("MAC_CLONE_GET").enable).toBe(true);
  });

  it("the same MAC read back in another format still undoes", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/mac-clone");
    const { jobId } = (await (await save(api, v.version, custom)).json()) as { jobId: number };
    await gate.settled();
    deco.get("MAC_CLONE_GET").mac = "aa:bb:cc:dd:ee:ff";
    await revert(api, jobId);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({ enable: false });
  });

  it("restores an earlier clone: off, then Revert sends mode and MAC back", async () => {
    const on = { enable: true, clone_mode: "custom", mac: "AA-BB-CC-DD-EE-FF" };
    const { api, deco, gate } = await mk({ initial: { MAC_CLONE_GET: on } });
    const v = await json(api, "/api/mac-clone");
    expect(v).toMatchObject({ enabled: true, cloneMode: "custom", mac: "AA-BB-CC-DD-EE-FF" });
    const res = await save(api, v.version, { ...custom, enable: false });
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    expect(deco.sent[0]!.body.params).toEqual({ enable: false });
    await revert(api, jobId);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual(on);
    expect(deco.get("MAC_CLONE_GET")).toEqual(on);
  });

  it("a connected device must be in the Deco's own list; the body carries connected_device", async () => {
    const { api, deco, gate } = await mk({ initial: { MAC_CLONE_CLIENT_LIST_GET: CLIENTS } });
    const v = await json(api, "/api/mac-clone");
    const bad = await save(api, v.version, {
      enable: true,
      cloneMode: "connected_device",
      mac: "AA-BB-CC-DD-EE-FF",
    });
    expect(bad.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
    const ok = await save(api, v.version, {
      enable: true,
      cloneMode: "connected_device",
      mac: FIRST_CLIENT_MAC,
    });
    expect(ok.status).toBe(202);
    await gate.settled();
    expect(deco.sent[0]!.body.params).toEqual({
      enable: true,
      clone_mode: "connected_device",
      mac: FIRST_CLIENT_MAC,
    });
  });

  it("refuses a wrong word, a bad MAC and a stale form; nothing is sent", async () => {
    const { api, deco } = await mk();
    const v = await json(api, "/api/mac-clone");
    expect((await save(api, v.version, custom, "yes")).status).toBe(400);
    for (const mac of ["FF-FF-FF-FF-FF-FF", "00-00-00-00-00-00", "01-00-5E-00-00-01", "nope"]) {
      expect((await save(api, v.version, { ...custom, mac })).status, mac).toBe(400);
    }
    expect((await save(api, "stale", custom)).status).toBe(409);
    expect(deco.sent).toHaveLength(0);
  });
});

describe("WAN Port", () => {
  const save = (api: Api, version: string, body: object) =>
    post(api, "/api/wan-port/save", { ...body, version, confirm: "wan-port" });

  it("fixes the linked port only; Revert sends {type:auto}", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/wan-port");
    expect(v).toMatchObject({ mode: "auto", linkedPort: 1 });
    const res = await save(api, v.version, { mode: "fixed", port: 1 });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    expect(deco.sent[0]).toEqual({
      name: "FIXED_WAN_PORT_SET",
      body: { operation: "set", params: { type: "fixed", fixed_wan_port: 1 } },
    });
    expect(deco.get("FIXED_WAN_PORT_GET")).toMatchObject({ type: "fixed", fixed_wan_port: 1 });
    await revert(api, jobId);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({ type: "auto" });
    expect(deco.get("FIXED_WAN_PORT_GET").type).toBe("auto");
  });

  it("auto from a fixed port: a Deco that resets fixed_wan_port still lets Revert fix it again", async () => {
    const fixed = {
      ...(fixtures.reads.get(0x4242) as object),
      type: "fixed",
      fixed_wan_port: 1,
    };
    const { api, deco, gate } = await mk({ initial: { FIXED_WAN_PORT_GET: fixed } });
    const v = await json(api, "/api/wan-port");
    const res = await save(api, v.version, { mode: "auto" });
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    expect(deco.get("FIXED_WAN_PORT_GET")).toMatchObject({ type: "auto", fixed_wan_port: -1 });
    await revert(api, jobId);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({ type: "fixed", fixed_wan_port: 1 });
    expect(deco.get("FIXED_WAN_PORT_GET")).toMatchObject({ type: "fixed", fixed_wan_port: 1 });
  });

  it("refuses any other port at the schema, the service and the gate", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/wan-port");
    expect((await save(api, v.version, { mode: "fixed" })).status).toBe(400); // schema: no port
    expect((await save(api, v.version, { mode: "fixed", port: -1 })).status).toBe(400);
    expect((await save(api, v.version, { mode: "auto", port: 1 })).status).toBe(400);
    const other = await save(api, v.version, { mode: "fixed", port: 0 }); // service
    expect(other.status).toBe(400);
    expect(((await other.json()) as { error: string }).error).toMatch(/Only the linked port/);
    expect(deco.sent).toHaveLength(0);
    // the gate checks the Deco's own fresh read, whatever a caller built
    const sub = gate.submit({
      area: "wan-port",
      write: "FIXED_WAN_PORT_SET",
      read: "FIXED_WAN_PORT_GET",
      body: { operation: "set", params: { type: "fixed", fixed_wan_port: 0 } },
      paths: ["type", "fixed_wan_port"],
      disruptive: true,
      confirm: "wan-port",
      restore: () => ({ operation: "set", params: { type: "auto" } }),
      allowNewKeys: true,
    });
    const job = await sub.finished;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/not the linked WAN port/);
    expect(deco.sent).toHaveLength(0);
  });

  it("with no linked port nothing can be fixed", async () => {
    const read = { ...(fixtures.reads.get(0x4242) as object), linked_port: -1 };
    const { api, deco } = await mk({ initial: { FIXED_WAN_PORT_GET: read } });
    const v = await json(api, "/api/wan-port");
    expect((await save(api, v.version, { mode: "fixed", port: 1 })).status).toBe(400);
    expect(deco.sent).toHaveLength(0);
  });
});

describe("IPTV/VLAN", () => {
  const OFF_BODY = { vlan: { enable: false, iptv_enable: false, support_tag_802_1q: false } };
  const save = (api: Api, version: string, confirm = "iptv") =>
    post(api, "/api/iptv/save", { action: "off", version, confirm });
  const onRead = () => {
    const base = structuredClone(fixtures.reads.get(0x420d)) as any;
    return {
      vlan: { ...base.vlan, enable: true, id: "10", priority: "1", iptv_enable: false },
    };
  };

  it("shows the VLAN read's own profile and numbers, null while off", async () => {
    const off = await json((await mk()).api, "/api/iptv");
    expect(off).toMatchObject({ profile: null, internetVlanId: null, iptvVlanId: null });
    const on = onRead();
    Object.assign(on.vlan, {
      isp_name: Buffer.from("Malaysia-Maxis 1").toString("base64"),
      iptv_id: 823,
      iptv_priority: 0,
    });
    expect(await json((await mk({ initial: { VLAN_GET: on } })).api, "/api/iptv")).toMatchObject({
      profile: "Malaysia-Maxis 1",
      internetVlanId: "10",
      internetVlanPriority: "1",
      iptvVlanId: "823",
      iptvVlanPriority: "0",
    });
  });

  it("writes the app's off body back and the Deco keeps iptv_port", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/iptv");
    expect(v).toMatchObject({ canWriteOff: true, vlanEnabled: false });
    const res = await save(api, v.version);
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    expect(deco.sent[0]).toEqual({
      name: "VLAN_SET",
      body: { operation: "set", params: OFF_BODY },
    });
    expect(await json(api, `/api/jobs/${jobId}`)).toMatchObject({ state: "done" });
    expect(deco.get("VLAN_GET").vlan.iptv_port).toEqual(
      (fixtures.reads.get(0x420d) as any).vlan.iptv_port,
    );
  });

  it("a Deco that drops iptv_port fails the verify, sends the snapshot back and stops writes", async () => {
    const { api, deco, gate } = await mk({ deco: { replaceVlan: true } });
    const v = await json(api, "/api/iptv");
    const res = await save(api, v.version);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    const job = await json(api, `/api/jobs/${jobId}`);
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/iptv_port/);
    expect(job.error).toMatch(/IPTV port map may have been dropped/);
    expect(gate.writesStopped()).toBeDefined();
    // The undo (the snapshot's own off body) went out once, then writes stopped.
    expect(deco.sent).toHaveLength(2);
    expect(deco.sent[1]!.body.params).toEqual(OFF_BODY);
  });

  it("refuses to write from a snapshot with Internet VLAN on: its restore is not settled", async () => {
    const { api, deco, gate } = await mk({ initial: { VLAN_GET: onRead() } });
    const v = await json(api, "/api/iptv");
    const { jobId } = (await (await save(api, v.version)).json()) as { jobId: number };
    await gate.settled();
    expect(await json(api, `/api/jobs/${jobId}`)).toMatchObject({ state: "failed" });
    expect(deco.sent).toHaveLength(0);
  });

  it("Revert from an off snapshot sends the app's off body again", async () => {
    const { api, deco, gate } = await mk();
    const v = await json(api, "/api/iptv");
    const { jobId } = (await (await save(api, v.version)).json()) as { jobId: number };
    await gate.settled();
    await revert(api, jobId);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual(OFF_BODY);
  });

  it("needs the typed word and a current form", async () => {
    const { api, deco } = await mk();
    const v = await json(api, "/api/iptv");
    expect((await save(api, v.version, "no")).status).toBe(400);
    expect((await save(api, "stale")).status).toBe(409);
    expect(deco.sent).toHaveLength(0);
  });
});
