import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  blockedViewSchema,
  clientDetailViewSchema,
  clientIpv6ViewSchema,
  clientsViewSchema,
  reservationViewSchema,
} from "../../../shared/schemas/clients.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { WRITE_APPLIERS } from "../../deco/fake/index.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { createGate } from "../../gate/jobs.ts";
import { policyRepo } from "../../gate/policy.ts";
import { bulkViewSchema, type BulkBatch } from "../../../shared/schemas/bulk.ts";
import { ISOLATION_OFF_REASON } from "../../../shared/schemas/clients.ts";
import { deviceMetaRepo } from "../../repos/deviceMetaRepo.ts";
import { settingsRepo } from "../../repos/settingsRepo.ts";
import { BULK_SETTING, stopBatch } from "./bulk.ts";
import { CLIENT_REMOVE_GRADES } from "../../gate/clientBody.ts";
import { createLockout } from "../../gate/lockout.ts";
import { auditRepo } from "../../repos/auditRepo.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { limits } from "../../limits.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";
import { createReads } from "../reads.ts";
import { setClientType, type ActionDeps } from "./actions.ts";
import {
  clearOfflineClients,
  removeClient,
  setClientIsolation,
  setClientMesh,
  setGlobalIsolation,
  setLinkPriority,
} from "./settings.ts";
import { buildGlobalIsolation, buildIsolation, buildLink, buildRemove } from "./body.ts";
import type { Started } from "../ipv6/ipv6.ts";
import type { Identity } from "./guard.ts";

const fixtures = loadFixtures();
const b64 = (s: string) => Buffer.from(s).toString("base64");

// In-memory Deco: reads from the fixtures, the client writes applied by the
// fake Deco's own appliers.
function memoryDeco(initial: Record<string, unknown> = {}) {
  const flags = {
    ignoreWrites: false,
    // Stores a new MAC lowercase, a different form from the one sent.
    lowerMac: false,
    // Stores another name for a blocked device.
    renameOnBlock: false,
    // An empty list reads back as {} (some firmwares).
    bracesWhenEmpty: false,
    // A CLIENT_LIST_SET also changes the client's name (a side effect).
    renameOnSet: false,
    // What the device or the Deco does to an entry right after a client write.
    afterWrite: undefined as ((entry: Record<string, unknown>) => void) | undefined,
  };
  const reads: string[] = [];
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const get = (name: string) => {
    if (!state.has(name))
      state.set(name, structuredClone(initial[name] ?? fixtures.reads.get(getEntry(name)!.opcode)));
    return state.get(name);
  };
  const port: RouterPort = {
    async read(name) {
      await Promise.resolve();
      reads.push(name);
      const v = structuredClone(get(name));
      if (flags.bracesWhenEmpty) {
        for (const key of ["client_list", "reservation_list"]) {
          if (Array.isArray(v[key]) && v[key].length === 0) delete v[key];
        }
      }
      return v;
    },
    async write(name, body) {
      sent.push({ name, body: structuredClone(body) });
      if (flags.ignoreWrites) return;
      const applier = WRITE_APPLIERS[getEntry(name)!.opcode]!;
      const readName = [
        ...state.keys(),
        "CLIENT_LIST_GET",
        "BLOCKED_LIST_GET",
        "IP_RESERVATION_LIST_GET",
        "CLIENT_ISOLATION_GET",
      ].find((n) => getEntry(n)?.opcode === applier.read)!;
      const next = applier.apply(
        structuredClone(get(readName)),
        structuredClone(body.params),
      ) as any;
      if (name === "CLIENT_LIST_BLOCK" || name === "IP_RESERVATION_LIST_ADD") {
        const added = (next.client_list ?? next.reservation_list).at(-1);
        if (flags.lowerMac) added.mac = added.mac.toLowerCase();
        if (flags.renameOnBlock) added.name = "eA==";
      }
      if (name === "CLIENT_LIST_SET" && flags.renameOnSet) {
        for (const item of body.params.client_list as { mac: string }[]) {
          next.client_list.find((c: { mac: string }) => c.mac === item.mac).name = "eA==";
        }
      }
      for (const item of (body.params as { client_list?: { mac: string }[] }).client_list ?? []) {
        const entry = next.client_list?.find((c: { mac: string }) => c.mac === item.mac);
        if (entry) flags.afterWrite?.(entry);
      }
      state.set(readName, next);
    },
  };
  return { port, sent, get, flags, reads };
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
    removeReadbackSettleMs: 5,
    missingKeyReadbackSettleMs: 5,
    isolationReadbackSettleMs: 5,
  });
});
afterEach(() => {
  restore();
  t.cleanup();
});

// The panel host: an address on the Deco's LAN, and whatever a test adds.
const HOST_IP = "192.168.68.2";
const NOBODY: Identity = { macs: new Set(), ips: new Set() };

async function mk(
  opts: {
    initial?: Record<string, unknown>;
    areas?: string[];
    requesterIp?: string | undefined;
    // The MAC the host's ARP table holds for the requester's address.
    requesterArpMac?: string;
    host?: Identity;
    // The panel host has no address on the Deco's LAN.
    hostOffLan?: boolean;
    // The app's own gate: nothing below m4-verified goes through.
    production?: boolean;
  } = {},
) {
  const deco = memoryDeco(opts.initial);
  const session = stubSession();
  // `shutPolls` > 0: no live link and a shut control port, for that many probes.
  const link = { shutPolls: 0 };
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: {
      status: () =>
        (link.shutPolls > 0
          ? { ...session.status(), state: "disconnected" }
          : session.status()) as never,
      probeReachable: async () => link.shutPolls === 0 || --link.shutPolls === 0,
    },
    lockout: createLockout(),
    enabledAreas: opts.areas ?? ["clients", "reservations"],
    allowUnverified: opts.production ? undefined : true, // tests only
  });
  let hostReads = 0;
  const requesterIp = "requesterIp" in opts ? opts.requesterIp : "127.0.0.1";
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: deco.port,
    session,
    gate,
    hostIdentity: () => {
      hostReads++;
      return {
        macs: (opts.host ?? NOBODY).macs,
        ips: new Set([...(opts.host ?? NOBODY).ips, ...(opts.hostOffLan ? [] : [HOST_IP])]),
      };
    },
    requestIp: () => requesterIp,
    neighbourMac: () => opts.requesterArpMac,
  });
  const api = authed(app, await login(app));
  return { app, api, deco, gate, link, hostReads: () => hostReads };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];

const waitJob = async (res: Response) => {
  expect(res.status).toBe(202);
  const { jobId } = (await res.json()) as { jobId: number };
  for (let i = 0; i < 400; i++) {
    const job = writeJobsRepo.get(t.db, jobId)!;
    if (["done", "failed", "restored"].includes(job.state)) {
      // The route drops its read cache a few microtasks after the row is final.
      await new Promise((r) => setTimeout(r, 0));
      return job;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("job did not finish");
};
const post = (api: Api, path: string, body?: unknown) => api(path, { method: "POST", body });
const refusal = async (res: Response) => (await res.json()) as { error: string; reason: string };

const ONLINE = "MAC-00000013"; // iot_device, 192.168.68.105
const OFFLINE = "MAC-00000014"; // phone

describe("rename", () => {
  it("sends the sparse Atlantis entry and verifies the name", async () => {
    const { api, deco } = await mk();
    const job = await waitJob(await post(api, `/api/clients/${ONLINE}/rename`, { name: " Lamp " }));
    expect(job.state).toBe("done");
    expect(deco.sent).toEqual([
      {
        name: "CLIENT_LIST_SET",
        body: {
          operation: "set",
          params: {
            client_list: [
              {
                mac: ONLINE,
                name: b64("Lamp"),
                user_set_name_type: true,
                client_type: "iot_device",
                enable_priority: false,
                remain_time: 0,
                space_id: "1",
              },
            ],
          },
        },
      },
    ]);
    const e = deco.get("CLIENT_LIST_GET").client_list.find((c: any) => c.mac === ONLINE);
    expect(e.name).toBe(b64("Lamp"));
  });

  it("restores the old name when the Deco keeps the new one only in part", async () => {
    // A rename the Deco acknowledges but does not apply is "not applied": failed, writes stopped.
    const { api, deco, gate } = await mk();
    deco.flags.ignoreWrites = true;
    const job = await waitJob(await post(api, `/api/clients/${OFFLINE}/rename`, { name: "New" }));
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/not applied/);
    expect(gate.writesStopped()).toBeDefined();
  });

  it("refuses an unchanged name, a bad name and an unknown device", async () => {
    const { api, deco } = await mk();
    expect(
      await refusal(await post(api, `/api/clients/${OFFLINE}/rename`, { name: "Device-6" })),
    ).toMatchObject({ reason: "unchanged" });
    expect((await post(api, `/api/clients/${OFFLINE}/rename`, { name: "  " })).status).toBe(400);
    expect(
      (await post(api, `/api/clients/${OFFLINE}/rename`, { name: "a".repeat(65) })).status,
    ).toBe(400);
    expect((await post(api, `/api/clients/${OFFLINE}/rename`, { name: "a\u0007b" })).status).toBe(
      400,
    );
    expect((await post(api, `/api/clients/MAC-99999999/rename`, { name: "x" })).status).toBe(404);
    expect(deco.sent).toEqual([]);
  });

  it("is refused when the clients area is not in DECO_WRITES", async () => {
    const { api, deco } = await mk({ areas: ["reservations"] });
    const res = await post(api, `/api/clients/${OFFLINE}/rename`, { name: "New" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "area_off" });
    expect(deco.sent).toEqual([]);
  });
});

describe("device type", () => {
  it("is refused in the normal path: the shape is inferred", async () => {
    const { api, deco } = await mk();
    const res = await post(api, `/api/clients/${OFFLINE}/type`, { type: "pc" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "unverified_shape" });
    expect(deco.sent).toEqual([]);
  });

  it("with the shape verified, a side effect on the echoed name fails the verify and restores", async () => {
    const { deco, gate } = await mk();
    const reads = createReads({
      port: deco.port,
      session: { status: () => stubSession().status() },
    });
    const actions = {
      reads,
      gate,
      db: t.db,
      host: () => ({ macs: new Set<string>(), ips: new Set([HOST_IP]) }),
      verifiedShapes: true,
    };
    const who = { requesterIp: "127.0.0.1" };
    deco.flags.renameOnSet = true;
    const started = await setClientType(actions, who, { mac: OFFLINE, type: "pc" });
    if (!started.ok) throw new Error(started.error);
    const [job] = await started.finished;
    expect(job!.state).not.toBe("done");
    // the restore body (type back, name as first read) was sent
    expect(deco.sent.length).toBeGreaterThan(1);
  });

  it("only offers values seen in reads", async () => {
    const { api } = await mk();
    expect((await post(api, `/api/clients/${OFFLINE}/type`, { type: "toaster" })).status).toBe(400);
  });
});

describe("block and unblock", () => {
  it("blocks an offline client with {mac, name, client_type} as read, then unblocks it", async () => {
    const { api, deco } = await mk();
    const job = await waitJob(await post(api, `/api/clients/${OFFLINE}/block`));
    expect(job.state).toBe("done");
    expect(deco.sent[0]).toEqual({
      name: "CLIENT_LIST_BLOCK",
      body: {
        operation: "block",
        params: { client_list: [{ mac: OFFLINE, name: b64("Device-6"), client_type: "phone" }] },
      },
    });
    const blocked = blockedViewSchema.parse(await (await api("/api/blocked")).json());
    expect(blocked.clients.map((c) => c.mac)).toContain(OFFLINE);
    const detail = clientDetailViewSchema.parse(
      await (await api(`/api/clients/${OFFLINE}`)).json(),
    );
    expect(detail).toMatchObject({ blocked: true, canBlock: false });
    expect(detail.blockRefusal?.reason).toBe("already_blocked");

    const un = await waitJob(await post(api, `/api/blocked/${OFFLINE}/unblock`));
    expect(un.state).toBe("done");
    expect(deco.sent[1]).toEqual({
      name: "BLOCKED_LIST_UNBLOCK",
      body: { operation: "unblock", params: { client_list: [OFFLINE] } },
    });
    expect(
      blockedViewSchema.parse(await (await api("/api/blocked")).json()).clients.map((c) => c.mac),
    ).not.toContain(OFFLINE);
  });

  it("verifies a block through the list even if the Deco reorders its clients", async () => {
    const { api, deco } = await mk();
    const orig = deco.port.read.bind(deco.port);
    let flip = false;
    deco.port.read = async (name, o) => {
      const v: any = await orig(name, o);
      if (flip && name === "BLOCKED_LIST_GET") v.client_list.reverse();
      return v;
    };
    flip = true;
    expect((await waitJob(await post(api, `/api/clients/${OFFLINE}/block`))).state).toBe("done");
  });

  it("refuses an already blocked device and an unblock of one that is not blocked", async () => {
    const { api } = await mk();
    expect(await refusal(await post(api, `/api/clients/MAC-00000010/block`))).toMatchObject({
      reason: "already_blocked",
    });
    expect((await post(api, `/api/blocked/${OFFLINE}/unblock`)).status).toBe(404);
  });

  it("unblocks a fixture-blocked device and can restore it", async () => {
    const { api, deco } = await mk();
    const job = await waitJob(await post(api, `/api/blocked/MAC-00000030/unblock`));
    expect(job.state).toBe("done");
    expect(JSON.parse(job.restoreJson!)).toMatchObject({
      write: "CLIENT_LIST_BLOCK",
      body: {
        operation: "block",
        params: {
          client_list: [{ mac: "MAC-00000030", name: "RGV2aWNlLTE4", client_type: "phone" }],
        },
      },
    });
    expect(deco.get("BLOCKED_LIST_GET").client_list).toHaveLength(1);
  });

  it("refuses an unblock whose entry lacks a name, since its undo would be invented", async () => {
    const { api, deco } = await mk();
    delete deco.get("BLOCKED_LIST_GET").client_list[0].name;
    const res = await post(api, `/api/blocked/MAC-00000030/unblock`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "unsupported" });
    expect(deco.sent).toEqual([]);
  });

  it("is refused when the clients area is not in DECO_WRITES", async () => {
    const { api, deco } = await mk({ areas: [] });
    const res = await post(api, `/api/clients/${OFFLINE}/block`);
    expect(await res.json()).toMatchObject({ reason: "area_off" });
    expect(deco.sent).toEqual([]);
  });
});

describe("block guard", () => {
  it("refuses blocking the requesting device by its socket address", async () => {
    const { api, deco } = await mk({ requesterIp: "192.168.68.105" });
    const res = await post(api, `/api/clients/${ONLINE}/block`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "self" });
    const detail = clientDetailViewSchema.parse(await (await api(`/api/clients/${ONLINE}`)).json());
    expect(detail).toMatchObject({ canBlock: false, blockRefusal: { reason: "self" } });
    expect(deco.sent).toEqual([]);
  });

  it("knows the requester by its ARP MAC when the Deco lists an old address", async () => {
    // The Deco still lists ONLINE at .105; the phone now asks from .200.
    const { api, deco } = await mk({
      requesterIp: "192.168.68.200",
      requesterArpMac: "mac00000013",
    });
    expect(await refusal(await post(api, `/api/clients/${ONLINE}/block`))).toMatchObject({
      reason: "self",
    });
    const list = clientsViewSchema.parse(await (await api("/api/clients")).json());
    expect(list.clients.find((x) => x.mac === ONLINE)?.isMe).toBe(true);
    expect(deco.sent).toEqual([]);
  });

  it("refuses everything when the request address is unknown", async () => {
    const { api, deco } = await mk({ requesterIp: undefined });
    expect(await refusal(await post(api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
      reason: "requester_unknown",
    });
    expect(deco.sent).toEqual([]);
  });

  it("refuses the panel host by MAC or address, even offline", async () => {
    const byMac = await mk({ host: { macs: new Set(["mac00000014"]), ips: new Set() } });
    expect(await refusal(await post(byMac.api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
      reason: "panel_host",
    });
    t.cleanup();
    t = makeTempDb();
    const byIp = await mk({ host: { macs: new Set(), ips: new Set(["192.168.68.105"]) } });
    expect(await refusal(await post(byIp.api, `/api/clients/${ONLINE}/block`))).toMatchObject({
      reason: "panel_host",
    });
  });

  it("refuses a Deco node and the main Deco's gateway address", async () => {
    const clients = structuredClone(fixtures.reads.get(0x4012)) as any;
    clients.client_list.push(
      { mac: "MAC-00000005", name: "eA==", client_type: "other", online: false },
      { mac: "MAC-00000077", name: "eA==", client_type: "other", online: true, ip: "203.0.113.3" },
    );
    const { api, deco } = await mk({ initial: { CLIENT_LIST_GET: clients } });
    expect(await refusal(await post(api, `/api/clients/MAC-00000005/block`))).toMatchObject({
      reason: "deco_node",
    });
    expect(await refusal(await post(api, `/api/clients/MAC-00000077/block`))).toMatchObject({
      reason: "gateway",
    });
    expect(deco.sent).toEqual([]);
  });

  it("refuses when the upstream cannot be read", async () => {
    const { api, deco } = await mk();
    const orig = deco.port.read.bind(deco.port);
    deco.port.read = (name, o) =>
      name === "IPV4_GET" ? Promise.reject(new Error("x")) : orig(name, o);
    const res = await post(api, `/api/clients/${OFFLINE}/block`);
    expect([409, 503]).toContain(res.status);
    expect(deco.sent).toEqual([]);
  });
});

describe("reservations", () => {
  const list = async (api: Api) =>
    reservationViewSchema.parse(await (await api("/api/reservations")).json());

  it("lists the new entry and the removal right after each job, from a warm cache", async () => {
    const { api } = await mk();
    const before = (await list(api)).reservations.length; // cached before the write
    const mac = "02-00-00-00-00-01";
    await waitJob(await post(api, "/api/reservations", { mac, ip: "192.168.68.240" }));
    const added = (await list(api)).reservations;
    expect(added).toHaveLength(before + 1);
    expect(added.map((r) => r.mac)).toContain(mac);
    await waitJob(await post(api, "/api/reservations/remove", { mac }));
    expect((await list(api)).reservations).toHaveLength(before);
  });

  it("adds a custom MAC (normalised), edits its address and removes it", async () => {
    const { api, deco } = await mk();
    const add = await waitJob(
      await post(api, "/api/reservations", { mac: "02:00:00:00:00:01", ip: "192.168.68.240" }),
    );
    expect(add.state).toBe("done");
    expect(deco.sent[0]).toEqual({
      name: "IP_RESERVATION_LIST_ADD",
      body: {
        operation: "add",
        params: { reservation_list: [{ mac: "02-00-00-00-00-01", ip: "192.168.68.240" }] },
      },
    });
    expect((await list(api)).reservations).toContainEqual(
      expect.objectContaining({ mac: "02-00-00-00-00-01", ip: "192.168.68.240", name: null }),
    );

    const edit = await waitJob(
      await post(api, "/api/reservations/edit", { mac: "02-00-00-00-00-01", ip: "192.168.68.241" }),
    );
    expect(edit.state).toBe("done");
    expect(deco.sent[1]).toEqual({
      name: "IP_RESERVATION_MODIFY",
      body: {
        operation: "edit",
        params: {
          original_mac: "02-00-00-00-00-01",
          original_ip: "192.168.68.240",
          mac: "02-00-00-00-00-01",
          ip: "192.168.68.241",
        },
      },
    });
    expect(JSON.parse(edit.restoreJson!).body.params).toMatchObject({
      original_ip: "192.168.68.241",
      ip: "192.168.68.240",
    });

    const rm = await waitJob(
      await post(api, "/api/reservations/remove", { mac: "02-00-00-00-00-01" }),
    );
    expect(rm.state).toBe("done");
    expect(deco.sent[2]).toEqual({
      name: "IP_RESERVATION_LIST_REMOVE",
      body: { operation: "remove", params: { reservation_list: ["02-00-00-00-00-01"] } },
    });
    expect((await list(api)).reservations.map((r) => r.mac)).toEqual([
      "MAC-00000021",
      "MAC-00000018",
    ]);
  });

  it("reserves an address for a listed client with its MAC as read, and joins its name", async () => {
    const { api, deco } = await mk();
    const job = await waitJob(
      await post(api, "/api/reservations", { mac: "mac-00000014", ip: "192.168.68.150" }),
    );
    expect(job.state).toBe("done");
    expect((deco.sent[0]!.body.params as any).reservation_list[0].mac).toBe(OFFLINE);
    const r = (await list(api)).reservations.find((x) => x.mac === OFFLINE);
    expect(r).toMatchObject({ name: "Device-6", online: false });
    const detail = clientDetailViewSchema.parse(
      await (await api(`/api/clients/${OFFLINE}`)).json(),
    );
    expect(detail.reservation).toEqual({ ip: "192.168.68.150" });
  });

  it.each([
    ["outside the subnet", "10.0.0.5", "bad_ip"],
    ["the LAN address", "192.168.68.1", "bad_ip"],
    ["a Deco node address", "192.168.68.250", "bad_ip"],
    ["the network address", "192.168.68.0", "bad_ip"],
    ["the broadcast address", "192.168.68.255", "bad_ip"],
    ["not an address", "192.168.68", "bad_ip"],
    ["reserved for another MAC", "192.168.68.20", "bad_ip"],
    ["used by an online client", "192.168.68.105", "bad_ip"],
  ])("refuses %s", async (_label, ip, reason) => {
    const { api, deco } = await mk();
    const res = await post(api, "/api/reservations", { mac: "02-00-00-00-00-01", ip });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason });
    expect(deco.sent).toEqual([]);
  });

  it("refuses a MAC that is not one, a MAC already reserved and a full list", async () => {
    const { api } = await mk();
    expect(
      await refusal(await post(api, "/api/reservations", { mac: "zz", ip: "192.168.68.150" })),
    ).toMatchObject({
      reason: "bad_mac",
    });
    expect(
      await refusal(
        await post(api, "/api/reservations", { mac: "MAC-00000021", ip: "192.168.68.150" }),
      ),
    ).toMatchObject({ reason: "mac_reserved" });
    t.cleanup();
    t = makeTempDb();
    const full = structuredClone(fixtures.reads.get(0x40c0)) as any;
    full.reservation_list_max_count = 2;
    const f = await mk({ initial: { IP_RESERVATION_LIST_GET: full } });
    expect(
      await refusal(
        await post(f.api, "/api/reservations", { mac: "02-00-00-00-00-01", ip: "192.168.68.150" }),
      ),
    ).toMatchObject({ reason: "list_full" });
  });

  it("refuses to edit or remove the reservation of the requesting device or the panel host", async () => {
    const resv = structuredClone(fixtures.reads.get(0x40c0)) as any;
    resv.reservation_list.push({ mac: "MAC-00000013", ip: "192.168.68.105" });
    const me = await mk({
      initial: { IP_RESERVATION_LIST_GET: resv },
      requesterIp: "192.168.68.105",
    });
    expect(
      await refusal(await post(me.api, "/api/reservations/remove", { mac: "MAC-00000013" })),
    ).toMatchObject({ reason: "self" });
    expect(
      await refusal(
        await post(me.api, "/api/reservations/edit", { mac: "MAC-00000013", ip: "192.168.68.151" }),
      ),
    ).toMatchObject({ reason: "self" });
    expect(me.deco.sent).toEqual([]);
    t.cleanup();
    t = makeTempDb();
    const host = await mk({
      initial: { IP_RESERVATION_LIST_GET: resv },
      host: { macs: new Set(["mac00000018"]), ips: new Set() },
    });
    expect(
      await refusal(await post(host.api, "/api/reservations/remove", { mac: "MAC-00000018" })),
    ).toMatchObject({
      reason: "panel_host",
    });
    const view = reservationViewSchema.parse(await (await host.api("/api/reservations")).json());
    expect(view.reservations.find((r) => r.mac === "MAC-00000018")?.editable).toBe(false);
    expect(view.reservations.find((r) => r.mac === "MAC-00000021")?.editable).toBe(true);
  });

  it("is refused when the reservations area is not in DECO_WRITES", async () => {
    const { api, deco } = await mk({ areas: ["clients"] });
    const res = await post(api, "/api/reservations", {
      mac: "02-00-00-00-00-01",
      ip: "192.168.68.150",
    });
    expect(await res.json()).toMatchObject({ reason: "area_off" });
    expect(deco.sent).toEqual([]);
  });
});

describe("local meta", () => {
  it("saves alias, notes and tags locally and shows them in the client detail", async () => {
    const { api, deco } = await mk();
    const put = await api(`/api/clients/${OFFLINE}/meta`, {
      method: "PUT",
      body: { alias: " Dad's phone ", notes: "", tags: ["family"], protected: false },
    });
    expect(await put.json()).toEqual({
      alias: "Dad's phone",
      notes: null,
      tags: ["family"],
      protected: false,
    });
    const detail = clientDetailViewSchema.parse(
      await (await api(`/api/clients/${OFFLINE}`)).json(),
    );
    expect(detail.meta).toEqual({
      alias: "Dad's phone",
      notes: null,
      tags: ["family"],
      protected: false,
    });
    expect(detail.client.name).toBe("Device-6"); // the router name is not replaced
    expect(deco.sent).toEqual([]);
    const row = t.db.$client.prepare("SELECT mac_hash FROM device_meta").all();
    expect(JSON.stringify(row)).not.toContain("00000014");
  });

  it("rejects an oversized alias and a bad MAC", async () => {
    const { api } = await mk();
    const bad = await api(`/api/clients/${OFFLINE}/meta`, {
      method: "PUT",
      body: { alias: "x".repeat(65), notes: null, tags: [], protected: false },
    });
    expect(bad.status).toBe(400);
    expect((await api("/api/clients/%24%24/meta")).status).toBe(400);
  });
});

describe("protected devices", () => {
  it("cannot be blocked, whoever asks, and the detail says why", async () => {
    // Asked from another device's address (the online client at .105), not from the target.
    const { api, deco } = await mk({ requesterIp: "192.168.68.105" });
    const put = await api(`/api/clients/${OFFLINE}/meta`, {
      method: "PUT",
      body: { alias: null, notes: null, tags: [], protected: true },
    });
    expect(put.status).toBe(200);
    const d = clientDetailViewSchema.parse(await (await api(`/api/clients/${OFFLINE}`)).json());
    expect(d).toMatchObject({ canBlock: false, blockRefusal: { reason: "protected" } });
    const res = await post(api, `/api/clients/${OFFLINE}/block`);
    expect(res.status).toBe(409);
    expect(await refusal(res)).toMatchObject({ reason: "protected" });
    expect(deco.sent).toEqual([]);
    // Cleared, it can be blocked again.
    await api(`/api/clients/${OFFLINE}/meta`, {
      method: "PUT",
      body: { alias: null, notes: null, tags: [], protected: false },
    });
    expect((await post(api, `/api/clients/${OFFLINE}/block`)).status).toBe(202);
  });
});

describe("client detail", () => {
  it("lets a plain unreserved client be given a reservation", async () => {
    const { api } = await mk();
    const d = clientDetailViewSchema.parse(await (await api(`/api/clients/${ONLINE}`)).json());
    expect(d).toMatchObject({ reservation: null, canAddReservation: true });
  });

  it("does not offer a reservation for a Deco unit's MAC", async () => {
    const devices = structuredClone(fixtures.reads.get(0x400f)) as any;
    devices.device_list[1].mac = "AA-BB-CC-00-00-01";
    const { api, deco } = await mk({ initial: { DEVICE_LIST_GET: devices } });
    const list = deco.get("CLIENT_LIST_GET");
    list.client_list.push({ ...list.client_list[0], mac: "AA-BB-CC-00-00-01" });
    const d = clientDetailViewSchema.parse(
      await (await api(`/api/clients/AA-BB-CC-00-00-01`)).json(),
    );
    expect(d.canAddReservation).toBe(false);
  });

  it("ignores a stale address on an offline client when judging a block", async () => {
    const { api, deco } = await mk({ requesterIp: "192.168.68.105" });
    const list = deco.get("CLIENT_LIST_GET");
    list.client_list.find((c: { mac: string }) => c.mac === OFFLINE).ip = "192.168.68.105";
    const d = clientDetailViewSchema.parse(await (await api(`/api/clients/${OFFLINE}`)).json());
    expect(d).toMatchObject({ canBlock: true, blockRefusal: null });
  });

  it("shows priority read-only with the QoS prerequisite", async () => {
    const { api } = await mk();
    const d = clientDetailViewSchema.parse(await (await api(`/api/clients/${ONLINE}`)).json());
    expect(d.priority).toMatchObject({
      enabled: false,
      remainTime: 0,
      countMax: 16,
      qosReady: false,
      writable: { ok: false, reason: expect.stringMatching(/Turn QoS on .* Deco app/) },
    });
    expect(d).toMatchObject({ canBlock: true, blockRefusal: null, blocked: false });
  });
});

describe("audit fixes", () => {
  it("refuses blocks and reservation changes when the request address matches no client", async () => {
    const resv = structuredClone(fixtures.reads.get(0x40c0)) as any;
    for (const ip of ["100.101.102.103", "fe80::1", "2001:db8::5"]) {
      const { api, deco } = await mk({
        requesterIp: ip,
        initial: { IP_RESERVATION_LIST_GET: resv },
      });
      expect(await refusal(await post(api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
        reason: "requester_unknown",
      });
      expect(
        await refusal(await post(api, "/api/reservations/remove", { mac: "MAC-00000021" })),
      ).toMatchObject({ reason: "requester_unknown" });
      expect(deco.sent).toEqual([]);
    }
  });

  it("accepts the panel host's own address as the requester", async () => {
    const { api } = await mk({ requesterIp: HOST_IP });
    expect((await waitJob(await post(api, `/api/clients/${OFFLINE}/block`))).state).toBe("done");
  });

  it("refuses everything when the panel host has no address on the Deco's LAN", async () => {
    const { api, deco } = await mk({ hostOffLan: true });
    expect(await refusal(await post(api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
      reason: "panel_host",
    });
    expect(deco.sent).toEqual([]);
  });

  it("reads the host's addresses on every request", async () => {
    const { api, hostReads } = await mk();
    await api("/api/reservations");
    await api("/api/reservations");
    expect(hostReads()).toBeGreaterThanOrEqual(2);
  });

  it("refuses to reserve a Deco unit's MAC or BSSID", async () => {
    const devices = structuredClone(fixtures.reads.get(0x400f)) as any;
    Object.assign(devices.device_list[1], {
      mac: "AA-BB-CC-00-00-01",
      bssid_2g: "AA-BB-CC-00-00-02",
      bssid_5g: "aa:bb:cc:00:00:03",
    });
    const { api, deco } = await mk({ initial: { DEVICE_LIST_GET: devices } });
    for (const mac of ["AA-BB-CC-00-00-01", "aa-bb-cc-00-00-02", "AA-BB-CC-00-00-03"]) {
      expect(
        await refusal(await post(api, "/api/reservations", { mac, ip: "192.168.68.150" })),
      ).toMatchObject({ reason: "deco_node" });
    }
    expect(deco.sent).toEqual([]);
  });

  it("reserves for this device or the panel host only at the address it holds now", async () => {
    const me = await mk({ requesterIp: "192.168.68.105" });
    expect(
      await refusal(await post(me.api, "/api/reservations", { mac: ONLINE, ip: "192.168.68.151" })),
    ).toMatchObject({ reason: "self" });
    expect(me.deco.sent).toEqual([]);
    const job = await waitJob(
      await post(me.api, "/api/reservations", { mac: ONLINE, ip: "192.168.68.105" }),
    );
    expect(job.state).toBe("done");
    t.cleanup();
    t = makeTempDb();
    const host = await mk({ host: { macs: new Set(["mac00000014"]), ips: new Set() } });
    expect(
      await refusal(
        await post(host.api, "/api/reservations", { mac: OFFLINE, ip: "192.168.68.151" }),
      ),
    ).toMatchObject({ reason: "self" });
  });

  it("a block stored under another MAC form fails verify and the restore runs", async () => {
    const { api, deco, gate } = await mk();
    deco.flags.lowerMac = true;
    const job = await waitJob(await post(api, `/api/clients/${OFFLINE}/block`));
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/restore did not verify/);
    expect(deco.sent.map((w) => w.name)).toEqual(["CLIENT_LIST_BLOCK", "BLOCKED_LIST_UNBLOCK"]);
    expect(gate.writesStopped()).toBeDefined();
  });

  it("a reservation stored under another MAC form fails verify and the restore runs", async () => {
    const { api, deco } = await mk();
    deco.flags.lowerMac = true;
    const job = await waitJob(
      await post(api, "/api/reservations", { mac: "02-00-00-00-0A-01", ip: "192.168.68.240" }),
    );
    expect(job.error).toMatch(/restore did not verify/);
    expect(deco.sent.map((w) => w.name)).toEqual([
      "IP_RESERVATION_LIST_ADD",
      "IP_RESERVATION_LIST_REMOVE",
    ]);
  });

  it("a block whose name the list changes fails verify", async () => {
    const { api, deco } = await mk();
    deco.flags.renameOnBlock = true;
    const job = await waitJob(await post(api, `/api/clients/${OFFLINE}/block`));
    // The block list kept it under another name: the unblock restore ran and verified.
    expect(job.state).toBe("restored");
    expect(job.error).toMatch(/restored via BLOCKED_LIST_UNBLOCK/);
    expect(auditRepo.list(t.db, { limit: 5 })[0]!.result).toBe("restored via BLOCKED_LIST_UNBLOCK");
    expect(deco.sent.map((w) => w.name)).toEqual(["CLIENT_LIST_BLOCK", "BLOCKED_LIST_UNBLOCK"]);
  });

  it("works when the Deco answers {} for an empty list", async () => {
    const { api, deco } = await mk({
      initial: {
        BLOCKED_LIST_GET: { max_count: 128 },
        IP_RESERVATION_LIST_GET: { reservation_list_max_count: 64 },
      },
    });
    deco.flags.bracesWhenEmpty = true;
    expect((await waitJob(await post(api, `/api/clients/${OFFLINE}/block`))).state).toBe("done");
    expect((await waitJob(await post(api, `/api/blocked/${OFFLINE}/unblock`))).state).toBe("done");
    const add = { mac: "02-00-00-00-00-01", ip: "192.168.68.240" };
    expect((await waitJob(await post(api, "/api/reservations", add))).state).toBe("done");
    const rm = await waitJob(await post(api, "/api/reservations/remove", { mac: add.mac }));
    expect(rm.state).toBe("done");
    expect(deco.sent.map((w) => w.name)).toHaveLength(4);
  });

  it("keeps a reservation inside the DHCP pool and off another device's lease", async () => {
    const { api } = await mk();
    for (const ip of ["192.168.68.50", "192.168.68.251"]) {
      expect(
        await refusal(await post(api, "/api/reservations", { mac: "02-00-00-00-00-01", ip })),
      ).toMatchObject({ reason: "bad_ip", error: expect.stringMatching(/DHCP range/) });
    }
    const leases = { client_lease: [{ mac: "MAC-00000099", ip: "192.168.68.240" }] };
    const l = await mk({ initial: { CLIENT_LEASE_GET: leases } });
    expect(
      await refusal(
        await post(l.api, "/api/reservations", { mac: "02-00-00-00-00-01", ip: "192.168.68.240" }),
      ),
    ).toMatchObject({ error: expect.stringMatching(/leased to another/) });
  });

  it("refuses a reservation when the DHCP pool or leases cannot be read", async () => {
    for (const name of ["DHCP_GET", "CLIENT_LEASE_GET"]) {
      t.cleanup();
      t = makeTempDb();
      const { api, deco } = await mk();
      const orig = deco.port.read.bind(deco.port);
      deco.port.read = (n, o) => (n === name ? Promise.reject(new Error("x")) : orig(n, o));
      const res = await post(api, "/api/reservations", {
        mac: "02-00-00-00-00-01",
        ip: "192.168.68.240",
      });
      expect(res.status).toBe(400);
      expect(deco.sent).toEqual([]);
    }
  });

  it("refuses an area that is off or writes stopped before any router read", async () => {
    const off = await mk({ areas: [] });
    expect(await refusal(await post(off.api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
      reason: "area_off",
    });
    expect(off.deco.reads).toEqual([]);
    t.cleanup();
    t = makeTempDb();
    const stopped = await mk();
    policyRepo.stop(t.db, { reason: "test", jobId: 1, at: 1 });
    expect(
      await refusal(
        await post(stopped.api, "/api/reservations", {
          mac: "02-00-00-00-00-01",
          ip: "192.168.68.240",
        }),
      ),
    ).toMatchObject({ reason: "writes_stopped" });
    expect(stopped.deco.reads).toEqual([]);
  });
});

describe("shapes the live runs did not cover", () => {
  const withClient = (patch: Record<string, unknown>) => {
    const list = structuredClone(fixtures.reads.get(0x4012)) as any;
    Object.assign(
      list.client_list.find((c: any) => c.mac === OFFLINE),
      patch,
    );
    return { CLIENT_LIST_GET: list };
  };

  it("refuses to rename a device with priority on or time remaining", async () => {
    for (const patch of [{ enable_priority: true }, { remain_time: 30 }]) {
      const { api, deco } = await mk({ initial: withClient(patch) });
      const res = await post(api, `/api/clients/${OFFLINE}/rename`, { name: "New" });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        reason: "unverified_shape",
        error: "Choose Off for High Priority first.",
      });
      expect(deco.sent).toEqual([]);
    }
  });

  it("refuses to rename a device the Deco reports without a name, and to block one without name or type", async () => {
    const { api, deco } = await mk({ initial: withClient({ name: undefined }) });
    expect(
      await refusal(await post(api, `/api/clients/${OFFLINE}/rename`, { name: "New" })),
    ).toMatchObject({
      reason: "unsupported",
    });
    expect(await refusal(await post(api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
      reason: "unsupported",
    });
    t.cleanup();
    t = makeTempDb();
    const typeless = await mk({ initial: withClient({ client_type: undefined }) });
    expect(await refusal(await post(typeless.api, `/api/clients/${OFFLINE}/block`))).toMatchObject({
      reason: "unsupported",
    });
    expect(deco.sent).toEqual([]);
    expect(typeless.deco.sent).toEqual([]);
  });

  it("still unblocks an entry that is no longer in the client list", async () => {
    const blocked = structuredClone(fixtures.reads.get(0x4018)) as any;
    blocked.client_list.push({ mac: "MAC-00000088", name: "eA==", client_type: "phone" });
    const { api, deco } = await mk({ initial: { BLOCKED_LIST_GET: blocked } });
    const job = await waitJob(await post(api, "/api/blocked/MAC-00000088/unblock"));
    expect(job.state).toBe("done");
    expect(deco.sent[0]!.body.params).toEqual({ client_list: ["MAC-00000088"] });
  });
});

describe("with the app's own gate (nothing below m4-verified)", () => {
  it("rename, block, unblock and the reservation writes finish; device type stays refused", async () => {
    const { api, deco } = await mk({ production: true });
    const run = async (path: string, body?: unknown) =>
      (await waitJob(await post(api, path, body))).state;
    expect(await run(`/api/clients/${OFFLINE}/rename`, { name: "New" })).toBe("done");
    expect(await run(`/api/clients/${OFFLINE}/block`)).toBe("done");
    expect(await run(`/api/blocked/${OFFLINE}/unblock`)).toBe("done");
    const add = { mac: "02-00-00-00-00-01", ip: "192.168.68.240" };
    expect(await run("/api/reservations", add)).toBe("done");
    expect(await run("/api/reservations/edit", { ...add, ip: "192.168.68.241" })).toBe("done");
    expect(await run("/api/reservations/remove", { mac: add.mac })).toBe("done");
    expect(deco.sent).toHaveLength(6);

    const sentBefore = deco.sent.length;
    const res = await post(api, `/api/clients/${OFFLINE}/type`, { type: "pc" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "unverified_shape" });
    expect(deco.sent).toHaveLength(sentBefore);
  });
});

// --- settings and removal (docs/protocol/clients.md sections 9-13) ---

const WIFI = "MAC-00000012"; // online phone, 192.168.68.100, on node 4 over 5 GHz
const NODE = "DEC0DE0000000000000000000000000000000004";
const OTHER_NODE = "DEC0DE0000000000000000000000000000000001";
const BLOCKED = "MAC-00000010";

// The feature actions as the live script runs them: the inferred shapes allowed.
async function actions(opts: Parameters<typeof mk>[0] = {}) {
  // The switch on unless a test says otherwise: a device's flag is refused while it is off.
  const initial = { CLIENT_ISOLATION_GET: { enable: true }, ...opts.initial };
  const m = await mk({ ...opts, initial });
  const deps: ActionDeps = {
    reads: createReads({ port: m.deco.port, session: stubSession() }),
    gate: m.gate,
    db: t.db,
    host: () => ({ macs: new Set(), ips: new Set([HOST_IP]) }),
    verifiedShapes: true,
  };
  const entry = (mac: string) =>
    m.deco.get("CLIENT_LIST_GET").client_list.find((c: { mac: string }) => c.mac === mac);
  return { ...m, deps, entry };
}
const who = { requesterIp: "127.0.0.1" };
const finish = async (started: Started) => {
  if (!started.ok) throw new Error(`refused: ${started.reason} ${started.error}`);
  const [job] = await started.finished;
  return job!;
};
const why = (started: Started) => (started.ok ? "started" : started.reason);

describe("client settings from the panel", () => {
  it.each([
    [`/api/clients/${WIFI}/link`, { node: NODE, band: null, confirm: "pin" }],
    [`/api/clients/${WIFI}/link`, { node: null, band: "band5", confirm: "pin" }],
    [`/api/clients/${WIFI}/link`, { node: OTHER_NODE, band: "band5", confirm: "pin" }],
    [`/api/clients/${OFFLINE}/remove`, undefined],
    ["/api/offline-clients/clear", { confirm: "clear" }],
  ])("%s is refused: the shape is inferred", async (path, body) => {
    const { api, deco } = await mk({ production: true });
    const res = await post(api, path, body);
    expect(res.status).toBe(409);
    expect((await refusal(res)).reason).toBe("unverified_shape");
    expect(deco.sent).toEqual([]);
  });

  it("shows each setting read-only with the reason", async () => {
    const { api } = await mk();
    const detail = clientDetailViewSchema.parse(await (await api(`/api/clients/${WIFI}`)).json());
    const { type, mesh, isolation, link } = detail.settings;
    expect(type.writable).toEqual({ ok: false, reason: expect.stringMatching(/verified/i) });
    expect(isolation!.writable).toEqual({ ok: false, reason: ISOLATION_OFF_REASON });
    expect([mesh!.writable.ok, link!.writable.ok]).toEqual([true, true]);
    expect(link!.current).toEqual({ node: NODE, band: "band5" });
    const view = await (await api("/api/client-isolation")).json();
    expect(view).toMatchObject({ writable: { ok: true } });
    const clearAll = await (await api("/api/client-isolation/clear-all")).json();
    expect(clearAll).toMatchObject({ writable: { ok: false } });
  });

  it("the app's own gate refuses every body, whatever built it", async () => {
    const { gate, deco, entry } = await actions({ production: true });
    const e = entry(WIFI);
    const pin = { band_auto: true, device_auto: false, device_id: NODE };
    const specs = [
      ["CLIENT_LIST_SET", buildLink(e, pin)],
      ["CLIENT_LIST_REMOVE", buildRemove([OFFLINE])],
    ] as const;
    for (const [write, body] of specs) {
      let job;
      try {
        job = await gate.submit({
          area: "clients",
          write,
          read: "CLIENT_LIST_GET",
          body,
          paths: [],
          confirm: "pin",
        }).finished;
      } catch (err) {
        expect(err).toMatchObject({ reason: "unverified" });
        continue;
      }
      expect(job.state).toBe("failed");
    }
    expect(deco.sent).toEqual([]);
  });

  it("the gate refuses a pin of both to another Deco: only the fresh read can tell", async () => {
    const { gate, deco, entry } = await actions({ production: true });
    const at = `client_list.[mac=${WIFI}].link_priority`;
    const pin = { band_auto: false, band: ["band5"], device_auto: false, device_id: OTHER_NODE };
    const job = await gate.submit({
      area: "clients",
      write: "CLIENT_LIST_SET",
      read: "CLIENT_LIST_GET",
      body: buildLink(entry(WIFI), pin),
      paths: [at],
      expected: { [at]: pin },
      disruptive: true,
      confirm: "pin",
    }).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toContain("linkOther is below m4-verified");
    expect(deco.sent).toEqual([]);
  });

  it("Mesh Technology and the tried Specified Connection go through the panel's own gate", async () => {
    const { api, deco } = await mk({ production: true });
    const entry = () =>
      deco.get("CLIENT_LIST_GET").client_list.find((c: { mac: string }) => c.mac === WIFI);
    const send = async (path: string, body: object) =>
      (await waitJob(await post(api, `/api/clients/${WIFI}/${path}`, body))).state;
    expect(await send("mesh", { enabled: false })).toBe("done");
    expect(await send("link", { node: NODE, band: "band5", confirm: "pin" })).toBe("done");
    expect(entry().link_priority).toEqual({
      band_auto: false,
      band: ["band5"],
      device_auto: false,
      device_id: NODE,
    });
    expect(await send("link", { node: null, band: null })).toBe("done");
    expect(entry()).toMatchObject({
      client_mesh: false,
      link_priority: { band_auto: true, device_auto: true },
    });
    expect(deco.sent).toHaveLength(3);
  });

  // The user's own earlier pin of one of the two: a shape the gate never sends.
  const ownPin = () => {
    const clients = structuredClone(fixtures.reads.get(0x4012)) as {
      client_list: Record<string, unknown>[];
    };
    clients.client_list.find((c) => c.mac === WIFI)!.link_priority = {
      band_auto: false,
      band: ["band5"],
      device_auto: true,
    };
    return { CLIENT_LIST_GET: clients };
  };

  it("sets a client with its own one-sided pin to Auto", async () => {
    const { deps, deco } = await actions({ production: true, initial: ownPin() });
    const auto = await setLinkPriority(deps, who, { mac: WIFI, node: null, band: null });
    expect((await finish(auto)).state).toBe("done");
    expect(deco.sent).toHaveLength(1);
  });

  it("a Specified Connection that does not take has no undo to be refused: nothing more is sent", async () => {
    const { deps, deco, entry } = await actions({ production: true, initial: ownPin() });
    deco.flags.ignoreWrites = true;
    const auto = await setLinkPriority(deps, who, { mac: WIFI, node: null, band: null });
    expect((await finish(auto)).state).toBe("failed");
    expect(deco.sent).toHaveLength(1);
    expect(entry(WIFI).link_priority).toMatchObject({ band: ["band5"] });
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  it("the Mesh Technology undo passes the panel's own gate", async () => {
    const { deps, deco, entry } = await actions({ production: true });
    let first = true;
    // the write lands, and something else changes with it: the old value is sent back
    deco.flags.afterWrite = (e) => {
      if (first) e.name = "eA==";
      first = false;
    };
    const job = await finish(await setClientMesh(deps, who, { mac: WIFI, enabled: false }));
    expect(deco.sent).toHaveLength(2);
    expect(entry(WIFI).client_mesh).toBe(true);
    expect(job.state).not.toBe("done");
  });

  it("refuses this device, the panel host, a Deco unit and the gateway", async () => {
    for (const opts of [
      { requesterIp: "192.168.68.100" },
      { host: { macs: new Set(["mac00000012"]), ips: new Set<string>() } },
    ]) {
      const { deps, deco } = await actions();
      const host = () => ({
        macs: opts.host?.macs ?? new Set<string>(),
        ips: new Set([HOST_IP]),
      });
      const me = { requesterIp: opts.requesterIp ?? "127.0.0.1" };
      const d = { ...deps, host };
      const refused = [
        await setClientIsolation(d, me, { mac: WIFI, enabled: true }),
        await setClientMesh(d, me, { mac: WIFI, enabled: false }),
        await setLinkPriority(d, me, { mac: WIFI, node: NODE, band: null, confirm: "pin" }),
      ].map(why);
      expect(refused).toEqual(Array(3).fill(opts.host ? "panel_host" : "self"));
      expect(deco.sent).toEqual([]);
    }
  });

  it("refuses a setting for a Deco unit or the gateway", async () => {
    const clients = structuredClone(fixtures.reads.get(0x4012)) as {
      client_list: Record<string, unknown>[];
    };
    const devices = structuredClone(fixtures.reads.get(0x400f)) as {
      device_list: { mac: string }[];
    };
    const wifi = clients.client_list.find((c) => c.mac === WIFI)!;
    wifi.mac = devices.device_list[0]!.mac;
    const { deps, deco } = await actions({ initial: { CLIENT_LIST_GET: clients } });
    const node = await setClientIsolation(deps, who, { mac: String(wifi.mac), enabled: true });
    expect(why(node)).toBe("deco_node");
    expect(deco.sent).toEqual([]);
  });

  it("isolation and Mesh Technology send their own entry and keep the name", async () => {
    const { deps, deco, entry } = await actions();
    const name = entry(WIFI).name;
    expect(
      (await finish(await setClientIsolation(deps, who, { mac: WIFI, enabled: true }))).state,
    ).toBe("done");
    expect(
      (await finish(await setClientMesh(deps, who, { mac: WIFI, enabled: false }))).state,
    ).toBe("done");
    expect(deco.sent.map((s) => Object.keys((s.body.params as any).client_list[0]).length)).toEqual(
      [6, 9],
    );
    expect(entry(WIFI)).toMatchObject({ name, enable_isolation: true, client_mesh: false });
  });

  it("only the read-back counts: an ignored write fails and is not reported done", async () => {
    const { deps, deco } = await actions();
    deco.flags.ignoreWrites = true;
    const job = await finish(await setClientIsolation(deps, who, { mac: WIFI, enabled: true }));
    expect(job.state).not.toBe("done");
  });

  it("a pin needs the word, a connected Deco and a band that is on; Auto needs neither", async () => {
    const { deps, deco, entry } = await actions();
    const pin = { mac: WIFI, node: NODE, band: "band5" as const };
    expect(why(await setLinkPriority(deps, who, pin))).toBe("unconfirmed");
    expect(why(await setLinkPriority(deps, who, { ...pin, node: "nope", confirm: "pin" }))).toBe(
      "offline",
    );
    expect(deco.sent).toEqual([]);
    expect((await finish(await setLinkPriority(deps, who, { ...pin, confirm: "pin" }))).state).toBe(
      "done",
    );
    expect(entry(WIFI).link_priority).toEqual({
      band_auto: false,
      band: ["band5"],
      device_auto: false,
      device_id: NODE,
    });
    // back to Auto, even from the pinned device's own browser
    const back = await setLinkPriority(
      deps,
      { requesterIp: "192.168.68.100" },
      { mac: WIFI, node: null, band: null },
    );
    expect((await finish(back)).state).toBe("done");
    expect(entry(WIFI).link_priority).toEqual({ band_auto: true, device_auto: true });
  });

  it("a pin that does not read back is never undone on its own: writes stop", async () => {
    const { deps, deco } = await actions();
    deco.flags.ignoreWrites = true;
    const job = await finish(
      await setLinkPriority(deps, who, { mac: WIFI, node: NODE, band: null, confirm: "pin" }),
    );
    expect(job.state).toBe("failed");
    expect(deco.sent).toHaveLength(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  const listWith = (mac: string, patch: Record<string, unknown>) => {
    const clients = structuredClone(fixtures.reads.get(0x4012)) as {
      client_list: Record<string, unknown>[];
    };
    Object.assign(
      clients.client_list.find((c) => c.mac === mac)!,
      patch,
    );
    return { CLIENT_LIST_GET: clients };
  };
  const off = { CLIENT_ISOLATION_GET: { enable: false } };

  it("turns Device Isolation on only with a list that reads empty", async () => {
    for (const flag of [true, undefined]) {
      const list = listWith(WIFI, { enable_isolation: flag });
      const { deps, deco } = await actions({ initial: { ...list, ...off } });
      expect(why(await setGlobalIsolation(deps, who, { enabled: true }))).toBe("isolation_list");
      expect(deco.sent).toEqual([]);
    }
    const { deps, deco } = await actions({ initial: off });
    expect((await finish(await setGlobalIsolation(deps, who, { enabled: true }))).state).toBe(
      "done",
    );
    expect(deco.sent[0]!.body).toEqual({ operation: "set", params: { enable: true } });
  });

  it("the gate itself refuses to turn it on with a device on the list", async () => {
    for (const flag of [true, undefined]) {
      const list = listWith(WIFI, { enable_isolation: flag });
      const { gate, deco } = await actions({ production: true, initial: { ...list, ...off } });
      const job = await gate.submit({
        area: "clients",
        write: "CLIENT_ISOLATION_SET",
        read: "CLIENT_ISOLATION_GET",
        body: buildGlobalIsolation(true),
        paths: ["enable"],
        restore: () => buildGlobalIsolation(false),
      }).finished;
      expect(job.state).toBe("failed");
      expect(job.error).toContain("isolation list");
      expect(deco.sent).toEqual([]);
    }
  });

  it("the gate itself refuses a device's flag while the switch is off", async () => {
    const { gate, deco, entry } = await actions({ production: true, initial: off });
    const job = await gate.submit({
      area: "clients",
      write: "CLIENT_LIST_SET",
      read: "CLIENT_LIST_GET",
      body: buildIsolation(entry(WIFI), true),
      paths: [`client_list.[mac=${WIFI}].enable_isolation`],
      disruptive: true,
    }).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toContain("Device Isolation is off");
    expect(deco.sent).toEqual([]);
  });

  it("changes no device's flag while the switch is off", async () => {
    for (const enabled of [true, false]) {
      const list = listWith(WIFI, { enable_isolation: !enabled });
      const { deps, deco } = await actions({ initial: { ...list, ...off } });
      const got = await setClientIsolation(deps, who, { mac: WIFI, enabled });
      expect(why(got)).toBe("isolation_off");
      expect(deco.sent).toEqual([]);
    }
  });

  it("isolates no Protected or offline device, and takes any device off the list", async () => {
    const offline = await actions();
    const refused = await setClientIsolation(offline.deps, who, { mac: OFFLINE, enabled: true });
    expect(why(refused)).toBe("offline");

    deviceMetaRepo.set(t.db, WIFI, { alias: "", notes: "", tags: [], protected: true }, 1);
    const on = await actions();
    expect(why(await setClientIsolation(on.deps, who, { mac: WIFI, enabled: true }))).toBe(
      "protected",
    );
    expect([...offline.deco.sent, ...on.deco.sent]).toEqual([]);

    // Removal only gives access back: a Protected device and this very browser may be removed.
    const listed = await actions({ initial: listWith(WIFI, { enable_isolation: true }) });
    const me = { requesterIp: "192.168.68.100" };
    const job = await finish(
      await setClientIsolation(listed.deps, me, { mac: WIFI, enabled: false }),
    );
    expect(job.state).toBe("done");
    expect(listed.entry(WIFI).enable_isolation).toBe(false);
  });

  it("never undoes a removal or a switch-off: that would isolate the device again", async () => {
    const list = listWith(WIFI, { enable_isolation: true });
    const removal = await actions({ initial: list });
    let first = true;
    removal.deco.flags.afterWrite = (e) => {
      if (first) e.name = "eA==";
      first = false;
    };
    const job = await finish(
      await setClientIsolation(removal.deps, who, { mac: WIFI, enabled: false }),
    );
    expect(job.state).toBe("failed");
    expect(job.restoreJson).toBeNull();
    expect(removal.deco.sent).toHaveLength(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();

    policyRepo.clear(t.db);
    const global = await actions({ initial: list });
    global.deco.flags.ignoreWrites = true;
    const offJob = await finish(await setGlobalIsolation(global.deps, who, { enabled: false }));
    expect(offJob.state).toBe("failed");
    expect(offJob.restoreJson).toBeNull();
    expect(global.deco.sent).toHaveLength(1);
  });

  it("reads once more when the change is slow to show", async () => {
    const { deps, deco } = await actions({ initial: off });
    const read = deco.port.read.bind(deco.port);
    let stale = 1;
    deco.port.read = async (name, opts) =>
      name === "CLIENT_ISOLATION_GET" && deco.sent.length > 0 && stale-- > 0
        ? { enable: false }
        : read(name, opts);
    const job = await finish(await setGlobalIsolation(deps, who, { enabled: true }));
    expect(job.state).toBe("done");
    expect(deco.sent).toHaveLength(1);
  });

  it("removes only offline clients that are neither blocked nor reserved", async () => {
    const { deps, deco } = await actions();
    expect(why(await removeClient(deps, who, { mac: WIFI }))).toBe("online");
    expect(why(await removeClient(deps, who, { mac: BLOCKED }))).toBe("blocked");
    expect(why(await clearOfflineClients(deps, who, { confirm: "yes" }))).toBe("unconfirmed");
    expect(deco.sent).toEqual([]);
    const job = await finish(await clearOfflineClients(deps, who, { confirm: "clear" }));
    expect(job.state).toBe("done");
    const list = (deco.sent[0]!.body.params as { client_list: { mac: string }[] }).client_list;
    expect(list.length).toBeGreaterThan(1);
    const macs = list.map((c) => c.mac);
    expect(macs).toContain(OFFLINE);
    expect(macs).not.toContain(BLOCKED);
    expect(macs).not.toContain(WIFI);
    for (const r of deco.get("IP_RESERVATION_LIST_GET").reservation_list) {
      expect(macs).not.toContain(r.mac);
    }
  });

  it("waits for a port that shuts after the removal, without reading it", async () => {
    const { deps, deco, link } = await actions();
    // The link drops and the port shuts once the removal is sent.
    let readsWhileShut = 0;
    const read = deco.port.read.bind(deco.port);
    const write = deco.port.write.bind(deco.port);
    deco.port.read = async (name, readOpts) => {
      if (link.shutPolls > 0) {
        readsWhileShut++;
        throw new Error("the control port is shut");
      }
      return read(name, readOpts);
    };
    deco.port.write = async (name, body, writeOpts) => {
      await write(name, body, writeOpts);
      link.shutPolls = limits.removeReadbackTries + 3;
    };
    const job = await finish(await removeClient(deps, who, { mac: OFFLINE }));
    expect(job.state).toBe("done");
    expect(readsWhileShut).toBe(0);
    expect(policyRepo.stopped(t.db)).toBeFalsy();
  });

  it("the gate itself refuses to remove an online or blocked client", async () => {
    const { gate, deco } = await actions();
    for (const mac of [WIFI, BLOCKED]) {
      const job = await gate.submit({
        area: "clients",
        write: "CLIENT_LIST_REMOVE",
        read: "CLIENT_LIST_GET",
        body: buildRemove([mac]),
        paths: [],
      }).finished;
      expect(job.state).toBe("failed");
    }
    expect(deco.sent).toEqual([]);
  });

  it("a removal has no undo: one that does not take stops writes, with one send", async () => {
    const { deps, gate, deco } = await actions();
    expect(() =>
      gate.submit({
        area: "clients",
        write: "CLIENT_LIST_REMOVE",
        read: "CLIENT_LIST_GET",
        body: buildRemove([OFFLINE]),
        paths: [],
        restore: () => buildRemove([OFFLINE]),
      }),
    ).toThrow(expect.objectContaining({ reason: "bad_spec" }));
    deco.flags.ignoreWrites = true;
    const job = await finish(await removeClient(deps, who, { mac: OFFLINE }));
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/still/i);
    expect(deco.sent).toHaveLength(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });
});

describe("read-backs that lose or change other keys", () => {
  it("Mesh Technology: a device that drops off is 'could not verify', with nothing sent back", async () => {
    const { deps, deco } = await actions();
    deco.flags.afterWrite = (e) => {
      delete e.client_mesh;
      e.online = false;
    };
    const job = await finish(await setClientMesh(deps, who, { mac: WIFI, enabled: false }));
    expect(job.state).toBe("failed");
    expect(job.error).toContain("could not verify:");
    expect(deco.sent).toHaveLength(1);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    // re-read before giving up
    expect(deco.reads.filter((r) => r === "CLIENT_LIST_GET").length).toBeGreaterThan(3);
  });

  it("Specified Connection: a missing link_priority counts as Auto only when Auto was sent", async () => {
    const clients = structuredClone(fixtures.reads.get(0x4012)) as {
      client_list: Record<string, unknown>[];
    };
    clients.client_list.find((c) => c.mac === WIFI)!.link_priority = {
      band_auto: true,
      device_auto: false,
      device_id: NODE,
    };
    const { deps, deco } = await actions({ initial: { CLIENT_LIST_GET: clients } });
    deco.flags.afterWrite = (e) => {
      delete e.link_priority;
      delete e.client_mesh; // gone with the connection: not a change
    };
    const auto = await setLinkPriority(deps, who, { mac: WIFI, node: null, band: null });
    expect((await finish(auto)).state).toBe("done");
  });

  it("Specified Connection: a pin that reads back without link_priority fails", async () => {
    const { deps, deco } = await actions();
    deco.flags.afterWrite = (e) => {
      delete e.link_priority;
    };
    const req = { mac: WIFI, node: NODE, band: null, confirm: "pin" };
    const job = await finish(await setLinkPriority(deps, who, req));
    expect(job.error).toContain("could not verify:");
    expect(deco.sent).toHaveLength(1);
  });

  it("Specified Connection: another setting changing with it fails the job", async () => {
    const { deps, deco } = await actions();
    deco.flags.afterWrite = (e) => void (e.enable_isolation = true);
    const req = { mac: WIFI, node: NODE, band: null, confirm: "pin" };
    expect((await finish(await setLinkPriority(deps, who, req))).state).toBe("failed");
  });

  it("remain_time must read back unchanged", async () => {
    const { deps, deco } = await actions();
    deco.flags.afterWrite = (e) => void (e.remain_time = 77);
    const job = await finish(await setClientIsolation(deps, who, { mac: WIFI, enabled: true }));
    expect(job.state).not.toBe("done");
  });

  it.each([-1, 0, 3600])(
    "with High Priority on (%s) mesh, isolation and Specified Connection are refused",
    async (remain) => {
      const clients = structuredClone(fixtures.reads.get(0x4012)) as {
        client_list: Record<string, unknown>[];
      };
      Object.assign(
        clients.client_list.find((c) => c.mac === WIFI)!,
        {
          enable_priority: true,
          remain_time: remain,
        },
      );
      const { deps, deco } = await actions({ initial: { CLIENT_LIST_GET: clients } });
      const results = [
        await setClientMesh(deps, who, { mac: WIFI, enabled: false }),
        await setClientIsolation(deps, who, { mac: WIFI, enabled: true }),
        await setLinkPriority(deps, who, { mac: WIFI, node: null, band: null }),
      ];
      for (const r of results) {
        expect(r).toMatchObject({ ok: false, error: "Choose Off for High Priority first." });
      }
      expect(deco.sent).toEqual([]);
    },
  );

  it("never undoes a setting over a High Priority turned on meanwhile", async () => {
    const { deps, deco } = await actions();
    deco.flags.afterWrite = (e) => Object.assign(e, { enable_priority: true, remain_time: -1 });
    const job = await finish(await setClientIsolation(deps, who, { mac: WIFI, enabled: true }, {}));
    expect(job).toMatchObject({
      state: "failed",
      error: expect.stringMatching(/High Priority was turned on meanwhile.*Choose Off/),
    });
    expect(deco.sent).toHaveLength(1);
    expect(policyRepo.stopped(t.db)).toBeDefined();
  });

  it("a removed device that reconnected does not fail the job, and the audit says so", async () => {
    const { deps, deco } = await actions();
    const entry = structuredClone(
      deco.get("CLIENT_LIST_GET").client_list.find((c: { mac: string }) => c.mac === OFFLINE),
    );
    const write = deco.port.write.bind(deco.port);
    deco.port.write = async (name, body, opts) => {
      await write(name, body, opts);
      deco.get("CLIENT_LIST_GET").client_list.push({ ...entry, online: true });
    };
    const job = await finish(await removeClient(deps, who, { mac: OFFLINE }));
    expect(job.state).toBe("done");
    // ... but it is no evidence that the removal works
    expect(job.error).toMatch(/^unproven: /);
    expect(JSON.stringify(auditRepo.list(t.db, { limit: 5 }))).toContain("reconnected");
  });

  it("promoting a single removal never enables Clear All", async () => {
    const entry = getEntry("CLIENT_LIST_REMOVE") as { grade: string };
    const grades = CLIENT_REMOVE_GRADES as { one: string };
    entry.grade = grades.one = "m4-verified";
    try {
      const { api, gate } = await mk({ production: true });
      const view = await (await api("/api/client-isolation/clear-all")).json();
      expect(view).toMatchObject({ writable: { ok: false } });
      const res = await post(api, "/api/offline-clients/clear", { confirm: "clear" });
      expect((await refusal(res)).reason).toBe("unverified_shape");
      const spec = (macs: string[]) => ({
        area: "clients",
        write: "CLIENT_LIST_REMOVE",
        read: "CLIENT_LIST_GET",
        body: buildRemove(macs),
        paths: [],
        confirm: "clear",
      });
      expect(() => gate.check(spec([OFFLINE]))).not.toThrow();
      expect(() => gate.check(spec([OFFLINE, "MAC-00000011"]))).toThrow(
        expect.objectContaining({ reason: "unverified" }),
      );
    } finally {
      entry.grade = grades.one = "inferred";
    }
  });
});

describe("bulk actions", () => {
  const view = async (res: Response) => bulkViewSchema.parse(await res.json()).batch!;
  const finished = async (api: Api): Promise<BulkBatch> => {
    for (let i = 0; i < 600; i++) {
      const batch = await view(await api("/api/bulk-clients"));
      if (batch.state === "finished") return batch;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("batch did not finish");
  };
  const start = async (api: Api, body: unknown) => {
    const res = await post(api, "/api/bulk-clients", body);
    expect(res.status).toBe(202);
    return finished(api);
  };
  const block = (...macs: string[]) => ({ action: "block", items: macs.map((mac) => ({ mac })) });
  const statuses = (b: BulkBatch) => b.items.map((i) => i.status);

  it("renames one client after another, each its own job, and keeps the result", async () => {
    const { api, deco } = await mk();
    const batch = await start(api, {
      action: "rename",
      items: [
        { mac: ONLINE, name: "Lamp" },
        { mac: OFFLINE, name: "Old phone" },
      ],
    });
    expect(statuses(batch)).toEqual(["done", "done"]);
    expect(batch.items.map((i) => i.label)).toEqual(["Device-5", "Device-6"]);
    expect(new Set(batch.items.map((i) => i.jobId)).size).toBe(2);
    expect(deco.sent.map((s) => s.name)).toEqual(["CLIENT_LIST_SET", "CLIENT_LIST_SET"]);
    // A reload (a new app, nothing running) still reads it; dismissing forgets it.
    expect(settingsRepo.get(t.db, BULK_SETTING)).toMatchObject({ state: "finished" });
    await post(api, "/api/bulk-clients/dismiss");
    expect(await (await api("/api/bulk-clients")).json()).toEqual({ batch: null });
  });

  it("reserves several clients, with the address checks of a single reservation", async () => {
    const { api, deco } = await mk();
    const batch = await start(api, {
      action: "reserve",
      items: [
        { mac: ONLINE, ip: "192.168.68.105" },
        { mac: OFFLINE, ip: "192.168.68.105" },
        { mac: "MAC-00000015", ip: "192.168.68.201" },
      ],
    });
    expect(statuses(batch)).toEqual(["done", "failed", "not_tried"]);
    expect(batch.items[1]!.message).toMatch(/^Not sent: /);
    expect(deco.sent).toHaveLength(1);
  });

  it("refuses the block of this device inside a batch and tries nothing after it", async () => {
    const { api, deco } = await mk({ requesterIp: "192.168.68.105" });
    const batch = await start(api, block(OFFLINE, ONLINE, "MAC-00000015"));
    expect(statuses(batch)).toEqual(["done", "failed", "not_tried"]);
    expect(batch.items[1]!.message).toMatch(/device you are using/);
    expect(batch.stopReason).toBe("Device-5 failed.");
    expect(deco.sent.map((s) => s.name)).toEqual(["CLIENT_LIST_BLOCK"]);
  });

  it("stops at the first write that does not take", async () => {
    const { api, deco } = await mk();
    deco.flags.ignoreWrites = true;
    const batch = await start(api, block(OFFLINE, "MAC-00000015"));
    expect(statuses(batch)).toEqual(["failed", "not_tried"]);
    expect(batch.items[0]!.jobId).not.toBeNull();
    expect(deco.sent).toHaveLength(1);
  });

  it("leaves the rest untried once writes are stopped", async () => {
    const { api, deco } = await mk();
    const write = deco.port.write.bind(deco.port);
    deco.port.write = async (...args) => {
      await write(...args);
      policyRepo.stop(t.db, { reason: "test stop", jobId: 1, at: Date.now() });
    };
    const batch = await start(api, {
      action: "rename",
      items: [
        { mac: ONLINE, name: "Lamp" },
        { mac: OFFLINE, name: "Old phone" },
      ],
    });
    expect(statuses(batch)).toEqual(["done", "not_tried"]);
    expect(batch.stopReason).toMatch(/writes are stopped/);
    expect(deco.sent).toHaveLength(1);
  });

  it("lets the write in flight finish when asked to stop, and sends no more", async () => {
    const { api, deco } = await mk();
    deco.flags.afterWrite = () => stopBatch(t.db);
    const batch = await start(api, {
      action: "rename",
      items: [
        { mac: ONLINE, name: "Lamp" },
        { mac: OFFLINE, name: "Old phone" },
      ],
    });
    expect(statuses(batch)).toEqual(["done", "not_tried"]);
    expect(batch.stopReason).toBe("Stopped at your request.");
  });

  it("caps a batch, refuses a repeated client and an area that is off", async () => {
    const { api, deco } = await mk({ areas: ["clients"] });
    const many = Array.from({ length: 11 }, (_, i) => `MAC-000000${20 + i}`);
    expect((await post(api, "/api/bulk-clients", block(...many))).status).toBe(400);
    expect((await post(api, "/api/bulk-clients", block(ONLINE, ONLINE))).status).toBe(400);
    const restoreCap = overrideLimits({ bulkClientMax: 1 });
    const over = await post(api, "/api/bulk-clients", block(ONLINE, OFFLINE));
    restoreCap();
    expect(over.status).toBe(400);
    const off = await post(api, "/api/bulk-clients", {
      action: "reserve",
      items: [{ mac: ONLINE, ip: "192.168.68.105" }],
    });
    expect(off.status).toBe(409);
    expect(deco.sent).toEqual([]);
    expect(await (await api("/api/bulk-clients")).json()).toEqual({ batch: null });
  });

  it("reads a batch cut off by a restart as unknown and not tried, never resent", async () => {
    const { api, deco } = await mk();
    const item = { label: "x", jobId: null, message: null };
    settingsRepo.set(
      t.db,
      BULK_SETTING,
      {
        startedAt: 1,
        action: "block",
        state: "running",
        stopping: false,
        stopReason: null,
        items: [
          { ...item, mac: ONLINE, status: "done" },
          { ...item, mac: OFFLINE, status: "sending" },
          { ...item, mac: "MAC-00000015", status: "pending" },
        ],
      },
      1,
    );
    const batch = await view(await api("/api/bulk-clients"));
    expect(statuses(batch)).toEqual(["done", "unknown", "not_tried"]);
    expect(batch.state).toBe("finished");
    expect(deco.sent).toEqual([]);
  });
});

describe("GET /api/client-ipv6", () => {
  const view = async (api: Api) => {
    const res = await api("/api/client-ipv6");
    expect(res.status).toBe(200);
    return clientIpv6ViewSchema.parse(await res.json());
  };

  it("needs a panel login", async () => {
    const { app } = await mk();
    expect((await app.request("/api/client-ipv6")).status).toBe(401);
  });

  it("groups each client's addresses in the router's order", async () => {
    const { api } = await mk();
    const v = await view(api);
    expect(v.prefix).toBe("2001:db8::3");
    expect(v.clients).toEqual([
      { mac: "MAC-00000012", ips: ["2001:db8::4", "2001:db8::5"] },
      { mac: "MAC-00000013", ips: ["2001:db8::6"] },
      { mac: "MAC-00000014", ips: ["2001:db8::7"] },
    ]);
  });

  it("tolerates odd entries, strips /64 and keeps off-prefix addresses", async () => {
    const client_list = [
      null,
      "junk",
      {},
      { mac: 5, ip: "2001:db8::9" },
      { mac: "MAC-00000012" },
      { mac: "MAC-00000012", ip: "not-an-address" },
      { mac: "MAC-00000012", ip: "2001:DB8:0:0::10/64" },
      { mac: "mac-00000012", ip: "2001:db8::10" },
      { mac: "MAC-00000012", ip: "fe80::1" },
      { mac: "MAC-00000013", ip: "2001:db8::11/48" },
    ];
    const { api } = await mk({ initial: { IPV6_CLIENT_LIST_GET: { client_list } } });
    expect((await view(api)).clients).toEqual([
      { mac: "MAC-00000012", ips: ["2001:db8::10", "fe80::1"] },
    ]);
  });

  it("is empty with IPv6 off, without reading the client list", async () => {
    const { api, deco } = await mk({ initial: { IPV6_GET: { enable_ipv6: false } } });
    expect(await view(api)).toMatchObject({ prefix: null, clients: [] });
    expect(deco.reads).toContain("IPV6_GET");
    expect(deco.reads).not.toContain("IPV6_CLIENT_LIST_GET");
  });

  it("answers 503 when the list cannot be read, and the client list still works", async () => {
    const { api, deco } = await mk();
    const read = deco.port.read.bind(deco.port);
    deco.port.read = (name, ...rest) =>
      name === "IPV6_CLIENT_LIST_GET" ? Promise.reject(new Error("down")) : read(name, ...rest);
    expect((await api("/api/client-ipv6")).status).toBe(503);
    expect((await api("/api/clients")).status).toBe(200);
  });
});
