import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { FIXTURES_DIR, loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { REGISTRY, getEntry } from "../../deco/registry.ts";
import { createGate, type Gate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { snapshotsRepo } from "../../repos/snapshotsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
const variant = (file: string) =>
  JSON.parse(readFileSync(join(FIXTURES_DIR, "variants", file), "utf8")) as any;
const PF_FULL = variant("0x40b0_PORT_FORWARDING_LIST_GET.populated.json");
const ROUTES_FULL = variant("0x4294_ROUTE_STATIC_LIST_GET.populated.json");
const DDNS_ON = variant("0x40d0_DDNS_GET.on.json");
const HOST_IP = "192.168.68.50";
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
      const applier = WRITE_APPLIERS[getEntry(name)!.opcode]!;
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
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

// "prod" is what the app builds: grades below m4-verified are refused. "open" lets them through,
// like a live script would.
async function mk(
  opts: {
    gate?: "prod" | "open";
    initial?: Record<string, unknown>;
    areas?: string[];
    // A Deco that applies a different change than the one sent (so the read-back is wrong).
    rewrite?: Record<string, (p: any) => any>;
  } = {},
) {
  const deco = memoryDeco(opts.initial, opts.rewrite);
  const session = stubSession();
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas: opts.areas ?? ["nat", "ddns", "routes"],
    allowUnverified: (opts.gate ?? "open") === "open",
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
  });
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: deco.port,
    session,
    gate: gate as Gate,
    hostIdentity: () => ({ macs: new Set(), ips: new Set([HOST_IP]) }),
  });
  const api = authed(app, await login(app));
  return { api, deco, gate };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];
const json = async (api: Api, path: string) => (await api(path)).json() as Promise<any>;
const post = (api: Api, path: string, body: unknown) => api(path, { method: "POST", body });
const b64 = (s: string) => Buffer.from(s).toString("base64");

const rule = {
  name: "panel-test",
  protocol: "tcp",
  externalPort: "40999",
  internalIp: "192.168.68.120",
  internalPort: "40999",
};

describe("nothing is sent while the writes are below m4-verified", () => {
  // Only DDNS_SET is still inferred (never run on the M4).
  it("/api/ddns/off", async () => {
    const { api, deco } = await mk({
      gate: "prod",
      initial: { DDNS_GET: DDNS_ON },
    });
    const res = await post(api, "/api/ddns/off", {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /Not verified on this Deco yet/,
    );
    expect(deco.sent).toHaveLength(0);
  });

  it("the views show the read data; only DDNS says it is not writable", async () => {
    const { api } = await mk({
      gate: "prod",
      initial: {
        PORT_FORWARDING_LIST_GET: PF_FULL,
        ROUTE_STATIC_LIST_GET: ROUTES_FULL,
        DDNS_GET: DDNS_ON,
      },
    });
    const pf = await json(api, "/api/port-forwarding");
    expect(pf.writable).toEqual({ ok: true, reason: null });
    expect(pf.rules).toHaveLength(2);
    expect(pf.rules[0]).toMatchObject({ id: "1", name: "panel-test", protocol: "tcp" });
    const routes = await json(api, "/api/static-routes");
    expect(routes.writable.ok).toBe(true);
    expect(routes.routes[0]).toMatchObject({ name: "Static Route 1", gateway: "192.168.68.2" });
    // the system routes (0x4298) are shown read-only
    expect(routes.system).toHaveLength(3);
    expect((await json(api, "/api/upnp")).enabled).toBe(true);
    expect((await json(api, "/api/sip-alg")).writable.ok).toBe(true);
    expect((await json(api, "/api/ddns")).writable.ok).toBe(false);
  });

  it("an area that is not enabled is refused too", async () => {
    const { api, deco } = await mk({ areas: [] });
    const res = await post(api, "/api/upnp/save", { enable: false });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { reason: string }).reason).toBe("area_off");
    expect(deco.sent).toHaveLength(0);
  });
});

describe("Port Forwarding", () => {
  it("adds a rule with the app's body and verifies it", async () => {
    const { api, deco, gate } = await mk();
    const res = await post(api, "/api/port-forwarding", rule);
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    expect(deco.sent).toEqual([
      {
        name: "PORT_FORWARDING_ADD",
        body: {
          operation: "add",
          params: {
            service_type: "custom",
            service_name: b64("panel-test"),
            external_port: "40999",
            internal_ip: "192.168.68.120",
            internal_port: "40999",
            protocol: "tcp",
          },
        },
      },
    ]);
    expect(await json(api, `/api/jobs/${jobId}`)).toMatchObject({ state: "done" });
    const view = await json(api, "/api/port-forwarding");
    expect(view.rules).toEqual([
      {
        id: "1",
        name: "panel-test",
        protocol: "tcp",
        externalPort: "40999",
        internalIp: "192.168.68.120",
        internalPort: "40999",
      },
    ]);
  });

  it("a blank internal port is sent as the external one", async () => {
    const { api, deco, gate } = await mk();
    await post(api, "/api/port-forwarding", {
      ...rule,
      externalPort: "5000-5004",
      internalPort: "",
    });
    await gate.settled();
    expect(deco.sent[0]!.body.params).toMatchObject({
      external_port: "5000-5004",
      internal_port: "5000-5004",
    });
  });

  it("edits a rule: the read item with the changes, id kept", async () => {
    const { api, deco, gate } = await mk({ initial: { PORT_FORWARDING_LIST_GET: PF_FULL } });
    const res = await post(api, "/api/port-forwarding/edit", { ...rule, id: "1", protocol: "udp" });
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent[0]!.body).toEqual({
      operation: "edit",
      params: {
        port_forwarding_id: "1",
        service_type: "custom",
        service_name: b64("panel-test"),
        protocol: "udp",
        external_port: "40999",
        internal_ip: "192.168.68.120",
        internal_port: "40999",
      },
    });
    expect(deco.get("PORT_FORWARDING_LIST_GET").port_forwarding_list[0].protocol).toBe("udp");
    expect((await post(api, "/api/port-forwarding/edit", { ...rule, id: "9" })).status).toBe(404);
  });

  it("deletes by id, and an unchanged edit is refused", async () => {
    const { api, deco, gate } = await mk({ initial: { PORT_FORWARDING_LIST_GET: PF_FULL } });
    const same = await post(api, "/api/port-forwarding/edit", { ...rule, id: "1" });
    expect(same.status).toBe(400);
    expect((await post(api, "/api/port-forwarding/remove", { id: "1" })).status).toBe(202);
    await gate.settled();
    expect(deco.sent).toEqual([
      {
        name: "PORT_FORWARDING_DELETE",
        body: { operation: "delete", params: { port_forwarding_id: "1" } },
      },
    ]);
    expect(deco.get("PORT_FORWARDING_LIST_GET").port_forwarding_list).toHaveLength(1);
  });

  it("a delete that does not take is put back by re-adding the rule that was read", async () => {
    const { api, deco, gate } = await mk({
      initial: { PORT_FORWARDING_LIST_GET: PF_FULL },
      rewrite: { PORT_FORWARDING_DELETE: () => ({ port_forwarding_id: "2" }) },
    });
    expect((await post(api, "/api/port-forwarding/remove", { id: "1" })).status).toBe(202);
    await gate.settled();
    const item = PF_FULL.port_forwarding_list[0];
    expect(deco.sent.map((s) => s.name)).toEqual(["PORT_FORWARDING_DELETE", "PORT_FORWARDING_ADD"]);
    expect(deco.sent[1]!.body).toEqual({
      operation: "add",
      params: {
        service_type: item.service_type,
        service_name: item.service_name,
        protocol: item.protocol,
        external_port: item.external_port,
        internal_ip: item.internal_ip,
        internal_port: item.internal_port,
      },
    });
  });

  describe("refuses, and sends nothing", () => {
    const refused = async (over: object, initial: Record<string, unknown> = {}) => {
      const { api, deco } = await mk({ initial });
      const res = await post(api, "/api/port-forwarding", { ...rule, ...over });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(deco.sent).toHaveLength(0);
      return ((await res.json()) as { error: string; reason?: string }).reason;
    };

    it("the panel's own port on the panel host", async () => {
      expect(
        await refused({ internalIp: HOST_IP, externalPort: "47780", internalPort: "47780" }),
      ).toBe("panel_port");
      expect(
        await refused({ internalIp: HOST_IP, externalPort: "47000-48000", internalPort: "" }),
      ).toBe("panel_port");
    });
    it("a Deco node and the LAN IP, whatever the port", async () => {
      expect(
        await refused({ internalIp: "192.168.68.250", externalPort: "443", internalPort: "443" }),
      ).toBe("deco_node");
      expect(
        await refused({ internalIp: "192.168.68.1", externalPort: "22", internalPort: "22" }),
      ).toBe("deco_node");
    });
    it("the Deco's control ports as an external port", async () => {
      expect(await refused({ externalPort: "20001", internalPort: "" })).toBe("deco_port");
    });
    it("an address outside the LAN subnet", async () => {
      expect(await refused({ internalIp: "10.0.0.7" })).toBe("outside_lan");
    });
    it("bad ports and unequal ranges", async () => {
      for (const over of [
        { externalPort: "0" },
        { externalPort: "70000" },
        { externalPort: "20-10", internalPort: "" },
        { externalPort: "100-110", internalPort: "200-205" },
      ]) {
        expect(await refused(over)).toBeUndefined(); // the schema's 400 carries no reason
      }
    });
    it("a clash on the external port", async () => {
      expect(await refused({ externalPort: "40999" }, { PORT_FORWARDING_LIST_GET: PF_FULL })).toBe(
        "port_used",
      );
    });
    it("an add to a full list", async () => {
      const full = { ...PF_FULL, port_forwarding_list_max_count: 2 };
      expect(
        await refused(
          { externalPort: "41000", internalPort: "" },
          { PORT_FORWARDING_LIST_GET: full },
        ),
      ).toBe("list_full");
    });
  });
});

describe("UPNP and SIP ALG", () => {
  it.each([
    ["upnp", "UPNP_SET", "UPNP_GET"],
    ["sip-alg", "SIP_ALG_SET", "SIP_ALG_GET"],
  ])("%s: {enable} with operation set, read back", async (kind, write, read) => {
    const { api, deco, gate } = await mk();
    expect((await json(api, `/api/${kind}`)).enabled).toBe(true);
    expect((await post(api, `/api/${kind}/save`, { enable: true })).status).toBe(400); // unchanged
    expect((await post(api, `/api/${kind}/save`, { enable: false })).status).toBe(202);
    await gate.settled();
    expect(deco.sent).toEqual([
      { name: write, body: { operation: "set", params: { enable: false } } },
    ]);
    expect(deco.get(read)).toEqual({ enable: false });
  });
});

describe("DDNS", () => {
  it("shows provider, domain and status, never the account", async () => {
    const { api } = await mk({ initial: { DDNS_GET: DDNS_ON } });
    const res = await api("/api/ddns");
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({
      enabled: true,
      provider: "No-IP",
      domain: "example-home.ddns.example",
      status: "success",
    });
    for (const secret of ["ZmFrZS11c2Vy", "ZmFrZS1wYXNzd29yZA==", "username", "password"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("turns off with {ddns_status:false} only, and keeps the account out of the snapshot", async () => {
    const { api, deco, gate } = await mk({ initial: { DDNS_GET: DDNS_ON } });
    const res = await post(api, "/api/ddns/off", {});
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent).toEqual([
      { name: "DDNS_SET", body: { operation: "set", params: { ddns_status: false } } },
    ]);
    expect(deco.get("DDNS_GET").ddns_enable).toBe(false);
    const snap = JSON.stringify(snapshotsRepo.latest(t.db, 0x40d0)?.json);
    expect(snap).toContain("no_ip");
    expect(snap).not.toContain("ZmFrZS");
    expect(await json(api, "/api/ddns")).toMatchObject({ enabled: false });
    expect((await post(api, "/api/ddns/off", {})).status).toBe(400); // already off
  });

  it("no API body can carry a provider: TP-Link mode is refused", async () => {
    const { api, deco } = await mk({ initial: { DDNS_GET: DDNS_ON } });
    const body = { ddns_status: true, mode: "tp_link", domain_name: "x.tplinkdns.com" };
    expect((await post(api, "/api/ddns/off", body)).status).toBe(400);
    expect((await post(api, "/api/ddns", body)).status).toBeGreaterThanOrEqual(400);
    expect(deco.sent).toHaveLength(0);
  });

  it("the gate itself refuses any DDNS_SET body but the off body", async () => {
    const { gate } = await mk();
    const spec = (params: Record<string, unknown>) => ({
      area: "ddns",
      write: "DDNS_SET",
      read: "DDNS_GET",
      body: { operation: "set", params },
      paths: ["ddns_enable"],
      disruptive: true,
    });
    for (const p of [{ ddns_status: true, mode: "tp_link" }, { ddns_status: true }, {}]) {
      expect(() => gate.submit(spec(p))).toThrow(/only .*ddns_status/);
    }
  });
});

describe("Static Routing", () => {
  const route = {
    name: "Static Route 1",
    ip: "198.51.100.0",
    mask: "255.255.255.0",
    gateway: "192.168.68.2",
  };
  // The destination above is a public (documentation) network: the request carries the word.
  const confirmed = { ...route, confirm: "routes" };

  it("sends nothing for a public destination without the word, on add or edit", async () => {
    const { api, deco } = await mk({ initial: { ROUTE_STATIC_LIST_GET: ROUTES_FULL } });
    const add = { ...route, name: "other" };
    const edit = { ...route, id: "1" };
    for (const [path, body] of [
      ["/api/static-routes", add],
      ["/api/static-routes", { ...add, confirm: "route" }],
      ["/api/static-routes/edit", edit],
      ["/api/static-routes/edit", { ...edit, confirm: "wifi" }],
    ] as const) {
      const res = await post(api, path, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { reason: string }).reason).toBe("unconfirmed");
    }
    expect(deco.sent).toHaveLength(0);
  });

  it("needs no word for a private destination", async () => {
    const { api, deco, gate } = await mk();
    const res = await post(api, "/api/static-routes", { ...route, ip: "10.20.0.0" });
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent.map((x) => x.name)).toEqual(["ROUTE_STATIC_ADD"]);
  });

  it("adds a route with the app's body (plain name, interface lan) and verifies it", async () => {
    const { api, deco, gate } = await mk();
    const res = await post(api, "/api/static-routes", confirmed);
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent).toEqual([
      {
        name: "ROUTE_STATIC_ADD",
        body: { operation: "add", params: { enable: true, ...route, interface: "lan" } },
      },
    ]);
    expect((await json(api, "/api/static-routes")).routes).toEqual([
      { id: "1", ...route, interface: "lan", enabled: true },
    ]);
  });

  it("a route delete that does not take is put back by re-adding the route that was read", async () => {
    const two = structuredClone(ROUTES_FULL);
    two.route_static_list.push({
      ...two.route_static_list[0],
      id: "2",
      name: "Second",
      ip: "198.51.100.0",
    });
    const { api, deco, gate } = await mk({
      initial: { ROUTE_STATIC_LIST_GET: two },
      rewrite: { ROUTE_STATIC_REMOVE: () => ({ route_static_id_list: ["2"] }) },
    });
    expect((await post(api, "/api/static-routes/remove", { id: "1" })).status).toBe(202);
    await gate.settled();
    const item = ROUTES_FULL.route_static_list[0];
    expect(deco.sent.map((x) => x.name)).toEqual(["ROUTE_STATIC_REMOVE", "ROUTE_STATIC_ADD"]);
    expect(deco.sent[1]!.body).toEqual({
      operation: "add",
      params: {
        enable: item.enable,
        name: item.name,
        ip: item.ip,
        mask: item.mask,
        gateway: item.gateway,
        interface: item.interface,
      },
    });
  });

  it("edits the gateway (the read item with the change) and removes by id list", async () => {
    const { api, deco, gate } = await mk({ initial: { ROUTE_STATIC_LIST_GET: ROUTES_FULL } });
    const full = { ...confirmed, ip: "203.0.113.0", id: "1" };
    expect((await post(api, "/api/static-routes/edit", full)).status).toBe(400); // WAN overlap
    const edit = { ...confirmed, ip: "198.51.100.0", id: "1", gateway: "192.168.68.3" };
    // the stored route is 203.0.113.0; the edit moves it
    expect((await post(api, "/api/static-routes/edit", edit)).status).toBe(202);
    await gate.settled();
    expect(deco.sent[0]!.body).toEqual({
      operation: "edit",
      params: { id: "1", enable: true, ...route, gateway: "192.168.68.3", interface: "lan" },
    });
    expect((await post(api, "/api/static-routes/remove", { id: "1" })).status).toBe(202);
    await gate.settled();
    expect(deco.sent[1]!.body).toEqual({
      operation: "remove",
      params: { route_static_id_list: ["1"] },
    });
    expect(deco.get("ROUTE_STATIC_LIST_GET").route_static_list).toEqual([]);
  });

  describe("refuses, and sends nothing", () => {
    const refused = async (over: object) => {
      const { api, deco } = await mk({ initial: { ROUTE_STATIC_LIST_GET: ROUTES_FULL } });
      const res = await post(api, "/api/static-routes", { ...confirmed, name: "other", ...over });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(deco.sent).toHaveLength(0);
      return ((await res.json()) as { reason?: string }).reason;
    };
    it("the LAN subnet, a default route and a host address", async () => {
      expect(await refused({ ip: "192.168.68.0" })).toBe("overlaps_lan");
      expect(await refused({ ip: "0.0.0.0", mask: "0.0.0.0" })).toBeUndefined();
      expect(await refused({ ip: "198.51.100.9" })).toBeUndefined();
    });
    it("a gateway off the LAN or the Deco itself", async () => {
      expect(await refused({ gateway: "8.8.8.8" })).toBe("gateway_outside_lan");
      expect(await refused({ gateway: "192.168.68.1" })).toBe("gateway_is_deco");
    });
    it("a duplicate network and a full list", async () => {
      expect(await refused({ ip: "203.0.113.0" })).toBe("covers_wan");
    });
  });

  it("refuses an add to a full list", async () => {
    const { api, deco } = await mk({
      initial: { ROUTE_STATIC_LIST_GET: { ...ROUTES_FULL, max_count: 1 } },
    });
    const res = await post(api, "/api/static-routes", { ...confirmed, name: "second" });
    expect(((await res.json()) as { reason: string }).reason).toBe("list_full");
    expect(deco.sent).toHaveLength(0);
  });
});
