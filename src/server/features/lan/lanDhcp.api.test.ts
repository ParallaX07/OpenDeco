// LAN IP and DHCP Server through the HTTP routes, the gate and an in-memory Deco on the fake's own
// appliers: exact bodies, the typed word, every refusal (range vs reservations / this computer /
// Deco units, LAN IP vs the WAN side and reservations), the production gate's refusal, and the
// automatic revert (timeout and failed check) of both writes.

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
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
import type { HostNet } from "../../gate/lanBody.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
const readName = (opcode: number) =>
  REGISTRY.find((e) => e.kind === "read" && e.opcode === opcode)!.name;
const ETH = { name: "eth0", ip: "192.168.68.120", mask: "255.255.255.0" };
const ETH_NEW = { name: "eth0", ip: "192.168.70.50", mask: "255.255.255.0" };
const DHCP_OLD = {
  start_ip: "192.168.68.100",
  end_ip: "192.168.68.250",
  dns1: "",
  dns2: "",
  gateway: "192.168.68.1",
  ip_amount_in_use: 5,
};

// `hold`: the first write lands only after that many reads of its target (Infinity: never), as a
// Deco that applies late; `readsFail`: reads of the target then throw once, on the second read after the write.
// `failAfterWrites`: every read of the LAN address throws once that many writes were sent.
type Hold = {
  hold?: number;
  readsFail?: boolean;
  holdWrite?: number;
  partial?: boolean;
  failAfterWrites?: number;
  // ... except this many reads (the undo's own read-back)
  okReads?: number;
};
function memoryDeco(initial: Record<string, unknown> = {}, migrate = true, late: Hold = {}) {
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const readLog: string[] = [];
  const get = (name: string) => {
    if (!state.has(name)) {
      state.set(name, structuredClone(initial[name] ?? fixtures.reads.get(getEntry(name)!.opcode)));
    }
    return state.get(name);
  };
  let held: { target: string; value: unknown; left: number } | null = null;
  let writes = 0;
  let heldDone = false;
  let readsAfterHeld = 0;
  let failedReads = 0;
  const port: RouterPort = {
    async read(name) {
      readLog.push(name);
      await Promise.resolve();
      if (
        late.failAfterWrites !== undefined &&
        sent.length >= late.failAfterWrites &&
        name === "LAN_IP_GET" &&
        failedReads++ >= (late.okReads ?? 0)
      ) {
        throw new Error("link closed");
      }
      if (held && held.target === name) {
        readsAfterHeld++;
        if (late.readsFail && readsAfterHeld === 2) throw new Error("link closed");
        if (--held.left < 0) {
          state.set(name, held.value);
          held = null;
        }
      }
      return structuredClone(get(name));
    },
    async write(name, body) {
      sent.push({ name, body: structuredClone(body) });
      if (late.hold !== undefined && !heldDone && writes++ === (late.holdWrite ?? 0)) {
        heldDone = true;
        const applier = WRITE_APPLIERS[getEntry(name)!.opcode]!;
        const target = readName(applier.read);
        const value = applier.apply(structuredClone(get(target)), structuredClone(body.params));
        // `partial`: the first key lands now, the rest only later (a part-way read-back).
        if (late.partial) {
          state.set(target, { ...get(target), start_ip: (value as { start_ip: string }).start_ip });
        }
        held = { target, value, left: late.hold };
        return;
      }
      const applier = WRITE_APPLIERS[getEntry(name)!.opcode]!;
      const target = readName(applier.read);
      state.set(target, applier.apply(structuredClone(get(target)), structuredClone(body.params)));
      // A Deco that carries the DHCP pool into a new LAN network (the fake's assumption).
      const moved = migrate
        ? (applier.also?.((op) => structuredClone(get(readName(op))), body.params) ?? {})
        : {};
      for (const [op, value] of Object.entries(moved)) state.set(readName(Number(op)), value);
    },
  };
  return { port, sent, get, readLog };
}

let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
beforeEach(() => {
  t = makeTempDb();
  restoreLimits = overrideLimits({
    postWriteLockoutMs: 50,
    lockNeverClosedCutoffMs: 10,
    lockedPortProbeGapMs: 5,
    minRequestGapMs: 0,
    rollbackConfirmMs: 150,
    rollbackCheckRetryMs: 10,
    rollbackCheckSettleMs: 20,
    rollbackBootGraceMs: 60_000,
    lanReadbackSettleMs: 5,
    lanReadbackTries: 8,
    lanLateApplyWaitMs: 300,
    lanRollbackConfirmMs: 900,
    lanLateWatchGapMs: 5,
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

async function mk(
  opts: {
    gate?: "prod" | "open";
    initial?: Record<string, unknown>;
    // This computer's networks (default: on the Deco's network, plus a second address in 192.168.70.0/24).
    nets?: HostNet[];
    migrate?: boolean;
    ok?: () => boolean;
    late?: Hold;
    // The session stays aimed at the old address (a Deco that never moved).
    stayAimed?: boolean;
  } = {},
) {
  const deco = memoryDeco(opts.initial, opts.migrate, opts.late);
  const session = stubSession();
  // The session follows the Deco to its new address, as the real one does.
  let aimedAt = "192.168.68.1";
  const nets = opts.nets ?? [ETH, ETH_NEW];
  const open = (opts.gate ?? "open") === "open";
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: {
      status: () => session.status() as never,
      probeReachable: async () => true,
      retarget: async (_from: string, to: string) => {
        if (!opts.stayAimed) aimedAt = to;
      },
      currentHost: () => aimedAt,
    },
    hostNets: () => nets,
    lockout: createLockout(),
    enabledAreas: ["lan"],
    allowUnverified: open,
    ...(open && { enabledGuarded: new Set([0x4214, 0x4212]) }),
    connectivityCheck: async () => ({ checkedAt: 1, ok: opts.ok ? opts.ok() : true, steps: [] }),
  });
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: deco.port,
    session,
    gate: gate as Gate,
    hostNets: () => nets,
  });
  return { api: authed(app, await login(app)), deco, gate };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];
const json = async (api: Api, path: string) => (await api(path)).json() as Promise<any>;
const post = (api: Api, path: string, body: unknown) => api(path, { method: "POST", body });
const until = async (fn: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};
// Keep is refused until lanLateApplyWaitMs after the first send (and while the lists read differently).
const keepWhenOpen = (gate: Gate, id: number) =>
  vi.waitFor(() => gate.keepChanges(id), { timeout: 3_000, interval: 10 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const row = (id: number) => writeJobsRepo.get(t.db, id)!;

const dhcp = async (api: Api, over: Record<string, string> = {}, confirm = "dhcp") => {
  const view = await json(api, "/api/dhcp");
  return post(api, "/api/dhcp/save", {
    settings: { ...view.settings, startIp: "192.168.68.99", ...over },
    version: view.version,
    confirm,
  });
};
const lanIp = async (api: Api, ip: string, mask = "255.255.255.0", confirm = "lan-ip") => {
  const view = await json(api, "/api/lan-ip");
  return post(api, "/api/lan-ip/save", { settings: { ip, mask }, version: view.version, confirm });
};
const refusal = async (r: Response) => ((await r.json()) as { error: string }).error;

describe("DHCP Server", () => {
  it("shows the read, who must stay in the pool and the lease list without an expiry", async () => {
    const { api } = await mk();
    const v = await json(api, "/api/dhcp");
    expect(v.settings).toEqual({
      startIp: "192.168.68.100",
      endIp: "192.168.68.250",
      dns1: "",
      dns2: "",
    });
    expect(v.gateway).toBe("192.168.68.1");
    expect(v.inUse).toBe(5);
    expect(v.keep.map((k: any) => k.ip).sort()).toEqual(
      ["192.168.68.101", "192.168.68.111", "192.168.68.120", "192.168.68.250"].sort(),
    );
    expect(v.leases).toHaveLength(5);
    expect(v.leases[0]).not.toHaveProperty("expires");
    // Marked from the reservation list, linked through the client list.
    expect(v.reservationsRead).toBe(true);
    const reserved = (await json(api, "/api/reservations")).reservations;
    for (const l of v.leases) {
      const r = reserved.find((x: any) => x.mac === l.mac);
      expect(l.reservedIp).toBe(r?.ip ?? null);
    }
    expect(v.smart.note).toMatch(/cannot be changed here/);
    expect(v.writable).toEqual({ ok: true, reason: null });
  });

  it("sends exactly the six keys of the read, edited, and nothing else", async () => {
    const { api, deco, gate } = await mk();
    const res = await dhcp(api, { startIp: "192.168.68.90", dns1: "1.1.1.1", dns2: "8.8.8.8" });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "done");
    expect(deco.sent).toEqual([
      {
        name: "DHCP_SET",
        body: {
          operation: "set",
          params: {
            start_ip: "192.168.68.90",
            end_ip: "192.168.68.250",
            dns1: "1.1.1.1",
            dns2: "8.8.8.8",
            gateway: "192.168.68.1",
            ip_amount_in_use: 5,
          },
        },
      },
    ]);
    expect(Object.keys(deco.sent[0]!.body.params as object)).not.toContain("lease_time");
    await until(() => row(jobId).rollbackCheckJson !== null);
    await keepWhenOpen(gate, jobId);
  });

  it("needs the typed word", async () => {
    const { api, deco } = await mk();
    const res = await dhcp(api, {}, "yes");
    expect(res.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
  });

  it("the production gate refuses a pool change as unverified, before anything is sent, but sends a DNS-only change", async () => {
    const { api, deco, gate } = await mk({ gate: "prod" });
    const res = await dhcp(api); // start_ip .99: a pool change
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    expect(row(jobId).error).toMatch(/Changing the pool .* is not available yet/);
    expect(deco.sent).toHaveLength(0);
    const dns = await dhcp(api, { startIp: "192.168.68.100", dns1: "1.1.1.1" });
    expect(dns.status).toBe(202);
    const next = ((await dns.json()) as { jobId: number }).jobId;
    await until(() => row(next).state === "done");
    expect(deco.sent).toHaveLength(1);
    await until(() => row(next).rollbackCheckJson !== null);
    await keepWhenOpen(gate, next);
  });

  it.each([
    [
      "an Address Reservation",
      { startIp: "192.168.68.105" },
      /192\.168\.68\.101 \(Address Reservation\)/,
    ],
    ["a Deco unit", { endIp: "192.168.68.240" }, /192\.168\.68\.250 \(Deco unit\)/],
    ["an address outside the network", { endIp: "192.168.69.250" }, /inside the home network/],
    ["the Deco's own address", { startIp: "192.168.68.1" }, /Deco's own address/],
    ["a start after the end", { startIp: "192.168.68.251" }, /greater than the End IP/],
  ])("refuses a pool that breaks %s", async (_n, over, text) => {
    const { api, deco } = await mk();
    const res = await dhcp(api, over);
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(text);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a pool that leaves out this computer, wherever it is now", async () => {
    const { api, deco } = await mk();
    const res = await dhcp(api, { startIp: "192.168.68.130" });
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/192\.168\.68\.120 \(this computer\)/);
    expect(deco.sent).toHaveLength(0);
  });

  it("keeps a static computer out of the pool and a leased one in it", async () => {
    const none = { IP_RESERVATION_LIST_GET: { reservation_list: [] } };
    const fixed = { name: "eth0", ip: "192.168.68.50", mask: "255.255.255.0" };
    const a = await mk({ initial: none, nets: [fixed] });
    const covers = await dhcp(a.api, { startIp: "192.168.68.40" });
    expect(covers.status).toBe(400);
    expect(await refusal(covers)).toMatch(/192\.168\.68\.50 \(this computer\)/);
    expect(a.deco.sent).toHaveLength(0);
    expect((await dhcp(a.api, { startIp: "192.168.68.111" })).status).toBe(202);
    const b = await mk({ initial: none });
    const drops = await dhcp(b.api, { startIp: "192.168.68.130" });
    expect(drops.status).toBe(400);
    expect(await refusal(drops)).toMatch(/192\.168\.68\.120 \(this computer\)/);
    expect(b.deco.sent).toHaveLength(0);
  });

  it("refuses a pool smaller than the addresses in use", async () => {
    const { api, deco } = await mk({
      initial: { DHCP_GET: { ...DHCP_OLD, ip_amount_in_use: 200 } },
    });
    const res = await dhcp(api, { startIp: "192.168.68.100", endIp: "192.168.68.200" });
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/smaller than the 200 addresses in use/);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses when the reservations cannot be read (fails closed)", async () => {
    const { api, deco } = await mk({
      initial: { IP_RESERVATION_LIST_GET: { reservation_list: 5 } },
    });
    const res = await dhcp(api);
    expect([400, 409, 503]).toContain(res.status);
    expect(deco.sent).toHaveLength(0);
  });

  it("reverts on timeout, restoring the whole read", async () => {
    const { api, deco } = await mk();
    const res = await dhcp(api, { startIp: "192.168.68.90", dns1: "1.1.1.1" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).rollbackState === "reverted");
    await until(() => row(row(jobId).rollbackJobId!).state === "done");
    expect(row(jobId).rollbackReason).toBe("timeout");
    expect(deco.sent).toHaveLength(2);
    expect(deco.sent[1]).toEqual({
      name: "DHCP_SET",
      body: { operation: "set", params: DHCP_OLD },
    });
    expect(deco.get("DHCP_GET")).toEqual(DHCP_OLD);
  });

  it("reverts when the connectivity check fails", async () => {
    const { api, deco } = await mk({ ok: () => false });
    const res = await dhcp(api, { startIp: "192.168.68.90" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).rollbackState === "reverted");
    expect(row(jobId).rollbackReason).toBe("check_failed");
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual(DHCP_OLD);
  });
});

describe("LAN IP", () => {
  it("shows what a change touches", async () => {
    const { api } = await mk();
    const v = await json(api, "/api/lan-ip");
    expect(v).toMatchObject({
      ip: "192.168.68.1",
      mask: "255.255.255.0",
      masks: ["255.255.255.0", "255.255.252.0", "255.255.0.0", "255.0.0.0"],
      reservedIps: ["192.168.68.111", "192.168.68.101"],
      pool: { start: "192.168.68.100", end: "192.168.68.250" },
      hostIps: ["192.168.68.120"],
      writable: { ok: false, reason: "Not verified on this Deco yet" },
    });
    expect(v.avoid).toContain("203.0.113.4");
  });

  it("sends exactly {lan_ip: {ip, mask}}", async () => {
    const { api, deco, gate } = await mk({
      initial: { IP_RESERVATION_LIST_GET: { reservation_list: [] } },
    });
    const res = await lanIp(api, "192.168.70.1", "255.255.255.0");
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "done");
    expect(deco.sent).toEqual([
      {
        name: "LAN_IP_SET",
        body: {
          operation: "set",
          params: { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" } },
        },
      },
    ]);
    await until(() => row(jobId).rollbackCheckJson !== null);
    await keepWhenOpen(gate, jobId);
  });

  it("needs the typed word and the production gate refuses it", async () => {
    const empty = { IP_RESERVATION_LIST_GET: { reservation_list: [] } };
    const a = await mk({ initial: empty });
    expect((await lanIp(a.api, "192.168.70.1", "255.255.255.0", "ok")).status).toBe(400);
    const b = await mk({ gate: "prod", initial: empty });
    const res = await lanIp(b.api, "192.168.70.1");
    expect(res.status).toBe(409);
    expect(await refusal(res)).toMatch(/Not verified on this Deco yet/);
    expect(a.deco.sent).toHaveLength(0);
    expect(b.deco.sent).toHaveLength(0);
  });

  it.each([
    ["a network address", "192.168.70.0", "255.255.255.0", /network address/],
    ["a broadcast address", "192.168.70.255", "255.255.255.0", /broadcast address/],
    ["a public network", "8.8.8.1", "255.255.255.0", /private/],
    ["a mask the app does not offer", "192.168.70.1", "255.255.255.128", /subnet mask|Invalid/i],
    ["the same address", "192.168.68.1", "255.255.255.0", /Nothing changed/],
  ])("refuses %s", async (_n, ip, mask, text) => {
    const { api, deco } = await mk({
      initial: { IP_RESERVATION_LIST_GET: { reservation_list: [] } },
    });
    const res = await lanIp(api, ip, mask);
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(text);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a network that contains the WAN side", async () => {
    const { api, deco } = await mk({
      initial: {
        LAN_IP_GET: {
          lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" },
          dns_server_ip: ["10.1.1.1"],
          wan_ip: ["10.0.0.5"],
        },
        IP_RESERVATION_LIST_GET: { reservation_list: [] },
      },
    });
    const res = await lanIp(api, "10.0.0.1", "255.0.0.0");
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/internet-side address 10\.0\.0\.5|10\.1\.1\.1/);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a network that would strand an Address Reservation", async () => {
    const { api, deco } = await mk();
    const res = await lanIp(api, "192.168.70.1");
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/Address Reservations would fall outside/);
    expect(deco.sent).toHaveLength(0);
  });

  it("reverts on timeout and on a failed check, back to the old address", async () => {
    const empty = { IP_RESERVATION_LIST_GET: { reservation_list: [] } };
    const a = await mk({ initial: empty });
    const first = (await (await lanIp(a.api, "192.168.70.1")).json()) as { jobId: number };
    await until(() => row(first.jobId).rollbackState === "reverted");
    await until(() => row(row(first.jobId).rollbackJobId!).state === "done");
    expect(row(first.jobId).rollbackReason).toBe("timeout");
    expect(a.deco.sent[1]).toEqual({
      name: "LAN_IP_SET",
      body: { operation: "set", params: { lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" } } },
    });
    expect(a.deco.get("LAN_IP_GET").lan_ip.ip).toBe("192.168.68.1");

    const b = await mk({ initial: empty, ok: () => false });
    const second = (await (await lanIp(b.api, "192.168.70.1")).json()) as { jobId: number };
    await until(() => b.deco.sent.length === 2);
    expect(row(second.jobId).rollbackReason).toBe("check_failed");
    expect(b.deco.sent[1]!.body.params).toEqual({
      lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" },
    });
  });

  const empty = { IP_RESERVATION_LIST_GET: { reservation_list: [] } };

  it("refuses a change this computer cannot follow (no address in the new network)", async () => {
    const { api, deco } = await mk({ initial: empty, nets: [ETH] });
    const res = await lanIp(api, "192.168.70.1");
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/no address in the new network/);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a network that overlaps another network of this computer", async () => {
    const { api, deco } = await mk({
      initial: empty,
      nets: [ETH, ETH_NEW, { name: "docker0", ip: "172.17.0.1", mask: "255.255.0.0" }],
    });
    const res = await lanIp(api, "172.17.0.1", "255.255.0.0");
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/overlaps docker0/);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a network that overlaps the WAN network", async () => {
    const { api, deco } = await mk({
      initial: {
        ...empty,
        IPV4_GET: {
          wan: { dial_type: "static", ip_info: { ip: "192.168.69.20", mask: "255.255.252.0" } },
        },
      },
    });
    const res = await lanIp(api, "192.168.70.1");
    expect(res.status).toBe(400);
    expect(await refusal(res)).toMatch(/overlaps the internet-side network/);
    expect(deco.sent).toHaveLength(0);
  });

  it("the gate refuses it too when the service is told otherwise", async () => {
    const { deco, gate } = await mk({ initial: empty, nets: [ETH] });
    const job = gate.submit({
      area: "lan",
      write: "LAN_IP_SET",
      read: "LAN_IP_GET",
      body: { operation: "set", params: { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" } } },
      paths: ["lan_ip.ip", "lan_ip.mask"],
      disruptive: true,
      confirm: "lan-ip",
      restore: (snap: any) => ({ operation: "set", params: { lan_ip: snap.lan_ip } }),
    });
    expect((await job.finished).state).toBe("failed");
    expect(row(job.jobId).error).toMatch(/no address in the new network/);
    expect(deco.sent).toHaveLength(0);
  });

  it("keeps the change when the Deco moved its DHCP pool into the new network", async () => {
    const { api, deco, gate } = await mk({ initial: empty });
    const { jobId } = (await (await lanIp(api, "192.168.70.1")).json()) as { jobId: number };
    await until(() => row(jobId).state === "done");
    expect(deco.get("DHCP_GET")).toMatchObject({
      start_ip: "192.168.70.100",
      end_ip: "192.168.70.250",
      gateway: "192.168.70.1",
    });
    await until(() => row(jobId).rollbackCheckJson !== null);
    await keepWhenOpen(gate, jobId);
  });

  it("reverts at once when the DHCP pool is not inside the new network", async () => {
    const { api, deco } = await mk({ initial: empty, migrate: false });
    const { jobId } = (await (await lanIp(api, "192.168.70.1")).json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    expect(row(jobId).error).toMatch(/DHCP pool or gateway/);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({
      lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" },
    });
  });

  it("refuses a session that cannot follow the Deco", async () => {
    const deco = memoryDeco(empty);
    const gate = createGate({
      db: t.db,
      mode: "fake",
      port: deco.port,
      session: {
        status: () => stubSession().status() as never,
        probeReachable: async () => true,
      },
      lockout: createLockout(),
      enabledAreas: ["lan"],
      allowUnverified: true,
      enabledGuarded: new Set([0x4212]),
      hostNets: () => [ETH, ETH_NEW],
    });
    const job = gate.submit({
      area: "lan",
      write: "LAN_IP_SET",
      read: "LAN_IP_GET",
      body: { operation: "set", params: { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" } } },
      paths: ["lan_ip.ip", "lan_ip.mask"],
      disruptive: true,
      confirm: "lan-ip",
      restore: (snap: any) => ({ operation: "set", params: { lan_ip: snap.lan_ip } }),
    });
    expect((await job.finished).state).toBe("failed");
    expect(row(job.jobId).error).toMatch(/cannot follow the Deco/);
    expect(deco.sent).toHaveLength(0);
  });
});

describe("a DHCP write the Deco applies late or never", () => {
  it("is kept when it lands within the wait", async () => {
    const { api, deco } = await mk({ late: { hold: 2 } });
    const res = await dhcp(api, { startIp: "192.168.68.90" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "done");
    expect(deco.sent).toHaveLength(1);
  });

  it("never landing: the snapshot is sent back and writes stop, not a bare not-applied", async () => {
    const { api, deco, gate } = await mk({ late: { hold: Infinity } });
    const res = await dhcp(api, { startIp: "192.168.68.90" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    expect(row(jobId).error).toMatch(/not applied/);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]).toEqual({
      name: "DHCP_SET",
      body: { operation: "set", params: DHCP_OLD },
    });
    await until(() => gate.writesStopped() !== undefined);
  });

  it("a read failing mid-wait gets the same undo and stop", async () => {
    const { api, deco, gate } = await mk({ late: { hold: Infinity, readsFail: true } });
    const res = await dhcp(api, { startIp: "192.168.68.90" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    expect(row(jobId).error).toMatch(/read-back failed while waiting/);
    await until(() => deco.sent.length === 2);
    await until(() => gate.writesStopped() !== undefined);
  });

  it("the first change landing after the undo names itself in the stop reason; no second undo", async () => {
    // The change lands after 14 reads. The watch only runs for the window, and a
    // 5 ms gap is ~15 ms on Windows timers, so a 300 ms window can close first.
    const restore = overrideLimits({ lanLateApplyWaitMs: 5_000 });
    try {
      const { api, deco, gate } = await mk({ late: { hold: 14, readsFail: true } });
      const res = await dhcp(api, { startIp: "192.168.68.90" });
      const { jobId } = (await res.json()) as { jobId: number };
      await until(() => row(jobId).state === "failed");
      await until(() => /landed after its undo/.test(gate.writesStopped()?.reason ?? ""), 5_000);
      expect(gate.writesStopped()?.reason).toMatch(/192\.168\.68\.90/);
      expect(deco.sent).toHaveLength(2); // the write and one undo, never a second
    } finally {
      restore();
    }
  });

  it("waits the whole window before calling a lan write not applied", async () => {
    const t0 = Date.now();
    const { api } = await mk({ late: { hold: Infinity } });
    const res = await dhcp(api, { startIp: "192.168.68.90" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
  });

  it("a LAN IP read that fails while waiting says the Deco may have moved, not 'not applied'", async () => {
    const { api, deco } = await mk({
      late: { hold: Infinity, readsFail: true },
      migrate: false,
      initial: { IP_RESERVATION_LIST_GET: { reservation_list: [] } },
    });
    const res = await lanIp(api, "192.168.70.1");
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    expect(row(jobId).error).toMatch(
      /could not be read; the Deco may have moved to 192\.168\.70\.1/,
    );
    expect(row(jobId).error).not.toMatch(/not applied/);
    expect(deco.sent).toHaveLength(1); // the undo is refused: the session cannot follow a Deco that never moved
  });

  it("an automatic revert that lands late is waited for, not failed", async () => {
    const { api, deco, gate } = await mk({ late: { hold: 6, holdWrite: 1 } });
    const res = await dhcp(api, { startIp: "192.168.68.90", dns1: "1.1.1.1" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).rollbackState === "reverted");
    await until(() => row(row(jobId).rollbackJobId!).state === "done");
    expect(deco.get("DHCP_GET")).toEqual(DHCP_OLD);
    expect(gate.writesStopped()).toBeUndefined();
  });

  it("an automatic revert that is part-way at the first read-back is waited for, not failed", async () => {
    const { api, deco, gate } = await mk({ late: { hold: 6, holdWrite: 1, partial: true } });
    const res = await dhcp(api, { startIp: "192.168.68.90", dns1: "1.1.1.1" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).rollbackState === "reverted");
    await until(() => row(row(jobId).rollbackJobId!).state === "done");
    expect(deco.get("DHCP_GET")).toEqual(DHCP_OLD);
    expect(gate.writesStopped()).toBeUndefined();
  });
});

describe("Keep waits out the Deco's late apply", () => {
  const NONE = { IP_RESERVATION_LIST_GET: { reservation_list: [] } };
  const dhcpJob = async (m: Awaited<ReturnType<typeof mk>>) => {
    const res = await dhcp(m.api, { startIp: "192.168.68.90" });
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).rollbackCheckJson !== null);
    return jobId;
  };
  const lanJob = async (m: Awaited<ReturnType<typeof mk>>) => {
    const res = await lanIp(m.api, "192.168.70.1");
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).rollbackCheckJson !== null);
    return jobId;
  };
  const refused = (gate: Gate, id: number, reason: string, msg: RegExp) =>
    expect(gate.keepChanges(id)).rejects.toMatchObject({
      reason,
      message: expect.stringMatching(msg),
    });

  it("DHCP_SET: refused with the seconds left before lanLateApplyWaitMs, accepted after", async () => {
    const m = await mk();
    const id = await dhcpJob(m);
    expect(row(id).firstSentAt).not.toBeNull();
    await refused(m.gate, id, "lan_not_settled", /Keep opens in \d+ s/);
    const view = await json(m.api, `/api/jobs/${id}`);
    expect(view.rollback.keepNotBefore).toBe(row(id).firstSentAt! + 300);
    const res = await post(m.api, `/api/jobs/${id}/keep`, {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { reason: string }).reason).toBe("lan_not_settled");
    await keepWhenOpen(m.gate, id);
    expect(row(id).rollbackState).toBe("kept");
  });

  it("LAN_IP_SET: refused before the wait, accepted after", async () => {
    const m = await mk({ initial: NONE });
    const id = await lanJob(m);
    await refused(m.gate, id, "lan_not_settled", /Keep opens in/);
    await keepWhenOpen(m.gate, id);
    expect(row(id).rollbackState).toBe("kept");
  });

  it("the send time is on the job row, so a new gate on the same database still refuses", async () => {
    // Building the second app (login hashing) can take longer than the 300 ms window
    // on a busy machine; a long window keeps this about the persisted send time.
    const restore = overrideLimits({ lanLateApplyWaitMs: 60_000 });
    try {
      const m = await mk();
      const id = await dhcpJob(m);
      const again = await mk(); // a restarted panel: new gate, same database
      await refused(again.gate, id, "lan_not_settled", /Keep opens in/);
    } finally {
      restore();
    }
  });

  it("DHCP_SET: refused when it reads differently, and when a reservation now falls outside the pool", async () => {
    const m = await mk();
    const id = await dhcpJob(m);
    await until(() => Date.now() >= row(id).firstSentAt! + 300);
    m.deco.get("DHCP_GET").start_ip = "192.168.68.101";
    await sleep(10);
    await refused(m.gate, id, "lan_changed", /no longer reads what was written/);
    m.deco.get("DHCP_GET").start_ip = "192.168.68.90";
    await sleep(10);
    m.deco.get("IP_RESERVATION_LIST_GET").reservation_list.push({
      mac: "AA-BB-CC-DD-EE-01",
      ip: "192.168.68.20",
      name: "x",
    });
    await refused(m.gate, id, "lan_changed", /changed/);
    m.deco.get("IP_RESERVATION_LIST_GET").reservation_list.pop();
    await sleep(10);
    await expect(m.gate.keepChanges(id)).resolves.toMatchObject({ rollbackState: "kept" });
  });

  it("LAN_IP_SET: refused when the address reads differently, and when the link is gone", async () => {
    const m = await mk({ initial: NONE });
    const id = await lanJob(m);
    await until(() => Date.now() >= row(id).firstSentAt! + 300);
    const was = structuredClone(m.deco.get("LAN_IP_GET").lan_ip);
    m.deco.get("LAN_IP_GET").lan_ip = { ip: "192.168.70.9", mask: "255.255.255.0" };
    await refused(m.gate, id, "lan_changed", /no longer reads what was written/);
    m.deco.get("LAN_IP_GET").lan_ip = was;
    await sleep(10);
    await expect(m.gate.keepChanges(id)).resolves.toMatchObject({ rollbackState: "kept" });
  });

  it("a failed re-read refuses Keep too", async () => {
    const late: Hold = {};
    const m = await mk({ initial: NONE, late });
    const id = await lanJob(m);
    await until(() => Date.now() >= row(id).firstSentAt! + 300);
    late.failAfterWrites = 1;
    await refused(m.gate, id, "lan_changed", /could not be re-read/);
    late.failAfterWrites = undefined;
    await sleep(10);
    await expect(m.gate.keepChanges(id)).resolves.toMatchObject({ rollbackState: "kept" });
  });

  it("LAN_IP_SET: a failed read while watching for a late landing says the Deco may have moved", async () => {
    const m = await mk({
      initial: NONE,
      late: { hold: Infinity, readsFail: true, failAfterWrites: 2, okReads: 1 },
      migrate: false,
      stayAimed: true,
    });
    const res = await lanIp(m.api, "192.168.70.1");
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => row(jobId).state === "failed");
    await until(
      () => /could not be read after the undo/.test(m.gate.writesStopped()?.reason ?? ""),
      5_000,
    );
    expect(m.gate.writesStopped()?.reason).toMatch(/may now be at 192\.168\.70\.1/);
  });

  it("a row with no send time opens Keep lanLateApplyWaitMs after its countdown starts, and never with no deadline", async () => {
    const m = await mk();
    const id = await dhcpJob(m);
    const sql = (q: string) => t.db.$client.exec(q);
    const deadline = Date.now() + 900 + 400;
    sql(
      `UPDATE write_jobs SET first_sent_at = NULL, rollback_deadline = ${deadline} WHERE id = ${id}`,
    );
    await refused(m.gate, id, "lan_not_settled", /Keep opens in/);
    const view = await json(m.api, `/api/jobs/${id}`);
    expect(view.rollback.keepNotBefore).toBe(deadline - 900 + 300);
    sql(`UPDATE write_jobs SET rollback_deadline = NULL WHERE id = ${id}`);
    await refused(m.gate, id, "lan_not_settled", /not known/);
    expect((await json(m.api, `/api/jobs/${id}`)).rollback.keepNotBefore).toBeNull();
    // countdown started 100 ms ago: still inside the wait
    sql(`UPDATE write_jobs SET rollback_deadline = ${Date.now() + 800} WHERE id = ${id}`);
    await refused(m.gate, id, "lan_not_settled", /Keep opens in/);
    // countdown started 350 ms ago: past the wait
    sql(`UPDATE write_jobs SET rollback_deadline = ${Date.now() + 550} WHERE id = ${id}`);
    await expect(m.gate.keepChanges(id)).resolves.toMatchObject({ rollbackState: "kept" });
  });

  it("checks the wait before any read, and shares one re-read, at most one per lanLateWatchGapMs", async () => {
    const m = await mk();
    const id = await dhcpJob(m);
    const reads = () => m.deco.readLog.filter((n) => n === "DHCP_GET").length;
    const before = reads();
    await refused(m.gate, id, "lan_not_settled", /Keep opens in/);
    expect(reads()).toBe(before); // refused by the wait: nothing was read
    await until(() => Date.now() >= row(id).firstSentAt! + 300);
    const gap = overrideLimits({ lanLateWatchGapMs: 150 });
    try {
      // a change that makes the re-read refuse, so Keep is never accepted here
      m.deco.get("DHCP_GET").start_ip = "192.168.68.101";
      const calls = await Promise.allSettled([1, 2, 3].map(() => m.gate.keepChanges(id)));
      expect(calls.every((c) => c.status === "rejected")).toBe(true);
      expect(reads()).toBe(before + 1); // one read shared by three calls
      await expect(m.gate.keepChanges(id)).rejects.toMatchObject({ reason: "lan_changed" });
      expect(reads()).toBe(before + 1); // inside the gap: the last result
      await sleep(170);
      await expect(m.gate.keepChanges(id)).rejects.toMatchObject({ reason: "lan_changed" });
      expect(reads()).toBe(before + 2);
    } finally {
      gap();
    }
  });
});
