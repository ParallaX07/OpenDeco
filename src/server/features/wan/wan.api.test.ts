import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  IPV4_CONFIRM,
  ipv4ViewSchema,
  type Ipv4Settings,
  type Ipv4View,
} from "../../../shared/schemas/ipv4.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { createGate, type GateDeps } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { policyRepo } from "../../gate/policy.ts";
import { limits } from "../../limits.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";

const fixtures = loadFixtures();
// The real PPPoE password as INTERNET_GET returns it on the test M4 (the fixture masks it).
const SECRET = "pppoe-secret-zq9";
const internetWithPassword = () => {
  const v = structuredClone(fixtures.reads.get(0x400c)) as any;
  v.ipv4.user_info.password = SECRET;
  return v;
};

// An in-memory Deco: reads from the fixtures; IPV4_SET deep-merges the partial
// body into IPV4_GET, as the fake Deco does.
const merge = (cur: any, p: any): any =>
  cur && p && typeof cur === "object" && typeof p === "object" && !Array.isArray(p)
    ? { ...cur, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, merge(cur[k], v)])) }
    : p;

type DecoOpts = {
  // IPV4_SET replaces the `wan` object instead of merging into it.
  replace?: boolean;
  // Runs after IPV4_SET is applied (to simulate a Deco that loses the account).
  afterSet?: (get: (name: string) => any) => void;
};

function memoryDeco(initial: Record<string, unknown> = {}, opts: DecoOpts = {}) {
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  // Every read and write in order, to see what ran after the write.
  const log: string[] = [];
  const get = (name: string) => {
    if (!state.has(name)) {
      state.set(
        name,
        structuredClone(
          initial[name] ??
            (name === "INTERNET_GET"
              ? internetWithPassword()
              : fixtures.reads.get(getEntry(name)!.opcode)),
        ),
      );
    }
    return state.get(name);
  };
  const port: RouterPort = {
    async read(name) {
      log.push(`read:${name}`);
      await Promise.resolve();
      return structuredClone(get(name));
    },
    async write(name, body) {
      log.push(`write:${name}`);
      sent.push({ name, body: structuredClone(body) });
      if (name === "IPV4_SET") {
        const p = body.params as { wan: object };
        state.set(
          "IPV4_GET",
          opts.replace
            ? { ...get("IPV4_GET"), wan: structuredClone(p.wan) }
            : merge(get("IPV4_GET"), p),
        );
        opts.afterSet?.(get);
      }
    },
  };
  return { port, sent, get, log };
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
    wanPppoeSettleMs: 0,
    wanPppoeCheckGapMs: 5,
    wanPppoeCheckTries: 3,
  });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
});

// `gate`: "prod" is what the app builds (IPV4_SET enabled, only the ping shape verified);
// "open" lets the unverified, guarded write through, like a live script would.
async function mk(
  opts: {
    gate?: "prod" | "open" | "guarded";
    initial?: Record<string, unknown>;
    deco?: DecoOpts;
  } = {},
) {
  const deco = memoryDeco(opts.initial, opts.deco);
  const session = stubSession();
  const mode = opts.gate ?? "open";
  // The link drops and the control port shuts for `shutPolls` probes, once the write was read
  // back (when `dropAfterReadBack` is set).
  const link = { dropAfterReadBack: 0, shutPolls: 0, readsWhileShut: 0 };
  const read = deco.port.read.bind(deco.port);
  deco.port.read = async (name, readOpts) => {
    if (link.shutPolls > 0) link.readsWhileShut++;
    const value = await read(name, readOpts);
    if (link.dropAfterReadBack > 0 && deco.sent.length > 0) {
      link.shutPolls = link.dropAfterReadBack;
      link.dropAfterReadBack = 0;
    }
    return value;
  };
  const gateDeps: GateDeps = {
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
    enabledAreas: ["wan"],
    allowUnverified: mode !== "prod",
    ...(mode === "open" && { enabledGuarded: new Set([0x4005]) }),
    // "guarded": a gate where IPV4_SET is not enabled (the guarded tier still holds).
    ...(mode === "guarded" && { enabledGuarded: new Set<number>() }),
    connectivityCheck: async () => ({ checkedAt: 1, ok: true, steps: [] }),
  };
  const gate = createGate(gateDeps);
  const app = createApp(await panelEnv(), { db: t.db, port: deco.port, session, gate });
  const api = authed(app, await login(app));
  return { api, deco, gate, gateDeps, link };
}
type Api = Awaited<ReturnType<typeof mk>>["api"];

const view = async (api: Api): Promise<Ipv4View> =>
  ipv4ViewSchema.parse(await (await api("/api/ipv4")).json());
const save = (api: Api, body: unknown) => api("/api/ipv4/save", { method: "POST", body });
const until = async (fn: () => boolean) => {
  for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(fn()).toBe(true);
};
const form = (v: Ipv4View, over: Partial<Ipv4Settings> = {}): Ipv4Settings => ({
  ...v.settings!,
  password: "",
  ...over,
});

describe("GET /api/ipv4", () => {
  it("needs a panel login", async () => {
    const { api } = await mk();
    const app = createApp(await panelEnv(), { db: t.db });
    expect(api).toBeDefined();
    expect((await app.request("/api/ipv4")).status).toBe(401);
  });

  it("shows the M4's PPPoE read: ping, status, form values; ping and the PPPoE form are writable, MTU Size is not", async () => {
    const { api } = await mk({ gate: "prod" });
    const v = await view(api);
    expect(v).toMatchObject({
      ignorePing: true,
      status: { connectionType: "pppoe", ip: "203.0.113.4", mask: "255.255.255.255" },
      settings: { connectionType: "pppoe", autoDns: true, mtu: 1480, username: "user-1" },
      writable: {
        ping: { ok: true, reason: null },
        settings: { ok: true, reason: null },
        mtu: { ok: false, reason: "Not verified on this Deco yet" },
      },
    });
    expect(v.settings).not.toHaveProperty("password");
  });

  it("shows PPPoE's service names, base64 or plain, and null when not reported", async () => {
    const read = structuredClone(fixtures.reads.get(0x4004)) as any;
    const service = async (info: unknown) => {
      read.wan.service_info = info;
      return (await view((await mk({ initial: { IPV4_GET: read } })).api)).pppoeService;
    };
    const b64 = Buffer.from("my isp").toString("base64");
    expect(await service({ enable: true, service_name: b64, server_name: "ac-1.example" })).toEqual(
      {
        enabled: true,
        serviceName: "my isp",
        concentratorName: "ac-1.example",
      },
    );
    expect(await service({ enable: false })).toEqual({
      enabled: false,
      serviceName: "",
      concentratorName: "",
    });
    expect(await service(undefined)).toBeNull();
    expect(await service("odd")).toBeNull();
  });

  it("a connection type without a body is shown read-only with a reason", async () => {
    const l2tp = structuredClone(fixtures.reads.get(0x4004)) as any;
    l2tp.wan.dial_type = "l2tp";
    const { api } = await mk({ initial: { IPV4_GET: l2tp } });
    const v = await view(api);
    expect(v.settings).toBeNull();
    expect(v.settingsNote).toMatch(/l2tp.*cannot be changed/);
  });
});

describe("the PPPoE password never leaves the panel", () => {
  it("is in no API response, snapshot, audit row or job row", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    const bodies = [
      JSON.stringify(v),
      await (await api("/api/overview")).text(),
      await (await api("/api/ipv6")).text(),
    ];
    // a write: the gate snapshots INTERNET_GET (which holds the password) before sending
    const res = await save(api, {
      kind: "ping",
      ignorePing: false,
      version: v.version,
      confirm: IPV4_CONFIRM,
    });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    bodies.push(JSON.stringify(deco.sent), await (await api(`/api/jobs/${jobId}`)).text());
    await gate.settled();
    bodies.push(
      await (await api(`/api/jobs/${jobId}`)).text(),
      await (await api("/api/status")).text(),
    );
    // a typed password is refused, and not echoed
    const typed = await save(api, {
      kind: "settings",
      settings: form(v, { password: "typed-pw-77" }),
      version: v.version,
      confirm: IPV4_CONFIRM,
    });
    bodies.push(await typed.text());
    for (const b of bodies) expect(b).not.toContain(SECRET);
    expect(bodies.join("")).not.toContain("typed-pw-77");
    // what the gate saved
    const client = t.db.$client;
    const stored = JSON.stringify(
      ["snapshots", "audit_log", "write_jobs"].map((tbl) =>
        client.prepare(`SELECT * FROM ${tbl}`).all(),
      ),
    );
    expect(stored).not.toContain(SECRET);
    // ...yet the snapshot of INTERNET_GET is there, minus the password
    expect(stored).toContain("dial_status");
  });
});

describe("the PPPoE password is in no log line", () => {
  it("not on a normal write, a Revert, or a write that loses the account (stops writes)", async () => {
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void lines.push(a.join(" "))),
    );
    try {
      const ok = await mk({ gate: "prod" });
      const v = await view(ok.api);
      await save(ok.api, {
        kind: "settings",
        settings: form(v, { autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
        version: v.version,
        confirm: "wan",
      });
      await until(() => ok.deco.sent.length === 1);
      await ok.gate.settled();
      await ok.api("/api/jobs/1/revert", { method: "POST" });
      await until(() => ok.deco.sent.length === 2);
      await ok.gate.settled();
      const lost = await mk({
        gate: "prod",
        deco: { afterSet: (get) => (get("INTERNET_GET").ipv4.user_info.password = "") },
      });
      const v2 = await view(lost.api);
      await save(lost.api, {
        kind: "ping",
        ignorePing: false,
        version: v2.version,
        confirm: "wan",
      });
      await until(() => lost.deco.sent.length === 1);
      await lost.gate.settled();
    } finally {
      for (const s of spies) s.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain(SECRET);
  });
});

describe("POST /api/ipv4/save", () => {
  it("the app's own gate sends a verified ping save (word, PPPoE guard, rollback watched)", async () => {
    const { api, deco, gate } = await mk({ gate: "prod" });
    const v = await view(api);
    const bad = await save(api, {
      kind: "ping",
      ignorePing: false,
      version: v.version,
      confirm: "x",
    });
    expect(bad.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
    const res = await save(api, {
      kind: "ping",
      ignorePing: false,
      version: v.version,
      confirm: "wan",
    });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    expect(deco.sent).toHaveLength(1);
    expect(await (await api(`/api/jobs/${jobId}`)).json()).toMatchObject({
      state: "done",
      rollback: { state: "pending" },
    });
    // The PPPoE account guard ran: INTERNET_GET was read again after the write.
    const afterWrite = deco.log.slice(deco.log.indexOf("write:IPV4_SET") + 1);
    expect(afterWrite).toContain("read:INTERNET_GET");
  });

  it("the app's own gate sends a PPPoE DNS change and refuses an MTU change with the reason, nothing sent for it", async () => {
    const { api, deco, gate } = await mk({ gate: "prod" });
    const v = await view(api);
    const mtu = await save(api, {
      kind: "settings",
      settings: form(v, { mtu: 1400 }),
      version: v.version,
      confirm: "wan",
    });
    expect(mtu.status).toBe(400);
    expect(await mtu.json()).toMatchObject({
      reason: "unverified",
      error: expect.stringMatching(/Not verified on this Deco yet.*MTU Size/),
    });
    expect(deco.sent).toHaveLength(0);
    // DNS and MTU together: the MTU still refuses it
    const both = await save(api, {
      kind: "settings",
      settings: form(v, { mtu: 1400, autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
      version: v.version,
      confirm: "wan",
    });
    expect(both.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
    // Manual DNS on its own is m4-verified (jobs 56-57): sent, with the MTU unchanged
    const dns = await save(api, {
      kind: "settings",
      settings: form(v, { autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
      version: v.version,
      confirm: "wan",
    });
    expect(dns.status).toBe(202);
    await gate.settled();
    expect(deco.sent).toHaveLength(1);
    expect(deco.sent[0]!.body.params).toEqual({
      wan: {
        dial_type: "pppoe",
        support_mtu_size: true,
        enable_auto_dns: false,
        mtu_size: 1480,
        ip_info: { dns1: "1.1.1.1", dns2: "9.9.9.9" },
      },
    });
  });

  it("the app's own gate stops an MTU change that bypasses the service: the job fails, nothing sent", async () => {
    const { gate, deco } = await mk({ gate: "prod" });
    const wan = {
      dial_type: "pppoe",
      support_mtu_size: true,
      enable_auto_dns: true,
      mtu_size: 1400,
    };
    const job = (await gate.submit({
      area: "wan",
      write: "IPV4_SET",
      read: "IPV4_GET",
      body: { operation: "set", params: { wan } },
      paths: Object.keys(wan).map((k) => `wan.${k}`),
      disruptive: true,
      confirm: "wan",
      restore: () => ({ operation: "set", params: { wan } }),
    }).finished) as { state: string; error: string | null };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/IPV4_SET shape mtu is below m4-verified/);
    expect(deco.sent).toHaveLength(0);
  });

  it("is refused as guarded while 0x4005 is not enabled, even when unverified shapes are allowed", async () => {
    const { api, deco } = await mk({ gate: "guarded" });
    const v = await view(api);
    const res = await save(api, {
      kind: "ping",
      ignorePing: false,
      version: v.version,
      confirm: "wan",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "guarded" });
    expect(deco.sent).toHaveLength(0);
  });

  it("needs the typed word", async () => {
    const { api, deco } = await mk();
    const v = await view(api);
    for (const confirm of ["", "ipv6", "WAN"]) {
      const res = await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ reason: "unconfirmed" });
    }
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a stale form and a no-op", async () => {
    const { api, deco } = await mk();
    const v = await view(api);
    const stale = await save(api, {
      kind: "ping",
      ignorePing: false,
      version: "x",
      confirm: "wan",
    });
    expect(await stale.json()).toMatchObject({ reason: "stale" });
    const same = await save(api, {
      kind: "ping",
      ignorePing: true,
      version: v.version,
      confirm: "wan",
    });
    expect(same.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
  });

  it("Ignore Ping from WAN: the partial body, verified; Revert sends the partial restore", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    const res = await save(api, {
      kind: "ping",
      ignorePing: false,
      version: v.version,
      confirm: "wan",
    });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => deco.sent.length === 1);
    expect(deco.sent[0]).toEqual({
      name: "IPV4_SET",
      body: { operation: "set", params: { wan: { enable_ping: false } } },
    });
    await gate.settled();
    const job = await (await api(`/api/jobs/${jobId}`)).json();
    expect(job).toMatchObject({ state: "done", rollback: { state: "pending" } });
    expect((await view(api)).ignorePing).toBe(false);
    // Revert
    const rev = await api(`/api/jobs/${jobId}/revert`, { method: "POST" });
    expect(rev.status).toBeLessThan(300);
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({ wan: { enable_ping: true } });
    expect(deco.get("IPV4_GET").wan.enable_ping).toBe(true);
    // the rest of the read is untouched (a merge, never a replace)
    expect(deco.get("IPV4_GET").wan.dial_type).toBe("pppoe");
  });

  it("manual DNS on PPPoE: the type body without credentials; the restore is the same per-type body from the snapshot", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    const res = await save(api, {
      kind: "settings",
      settings: form(v, { autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
      version: v.version,
      confirm: "wan",
    });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await until(() => deco.sent.length === 1);
    expect(deco.sent[0]!.body.params).toEqual({
      wan: {
        dial_type: "pppoe",
        support_mtu_size: true,
        enable_auto_dns: false,
        mtu_size: 1480,
        ip_info: { dns1: "1.1.1.1", dns2: "9.9.9.9" },
      },
    });
    await gate.settled();
    await api(`/api/jobs/${jobId}/revert`, { method: "POST" });
    await until(() => deco.sent.length === 2);
    // never a bare partial: the full body, and no ISP-assigned ip_info
    expect(deco.sent[1]!.body.params).toEqual({
      wan: { dial_type: "pppoe", support_mtu_size: true, enable_auto_dns: true, mtu_size: 1480 },
    });
  });

  it("an MTU change is refused by the service even where the gate allows unverified shapes", async () => {
    const { api, deco } = await mk();
    const v = await view(api);
    const res = await save(api, {
      kind: "settings",
      settings: form(v, { mtu: 1400 }),
      version: v.version,
      confirm: "wan",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: "unverified" });
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses what cannot be undone or has no body: a typed password, PPPoE moves, MTU over 1492", async () => {
    const { api, deco } = await mk();
    const v = await view(api);
    const send = (settings: unknown) =>
      save(api, { kind: "settings", settings, version: v.version, confirm: "wan" });
    const pw = await send(form(v, { password: "newpass1" }));
    expect(pw.status).toBe(400);
    expect(await pw.json()).toMatchObject({ reason: "unsupported" });
    const away = await send(form(v, { connectionType: "dynamic_ip", mtu: 1500 }));
    expect(await away.json()).toMatchObject({ reason: "unsupported" });
    // the username is the account: changing it is refused like the password
    const name = await send(form(v, { username: "other-user" }));
    expect(await name.json()).toMatchObject({ reason: "unsupported" });
    const mtu = await send(form(v, { mtu: 1500 }));
    expect(mtu.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
  });

  it("Static IP needs a gateway in the subnet", async () => {
    const { api, deco } = await mk();
    const v = await view(api);
    const res = await save(api, {
      kind: "settings",
      settings: form(v, {
        connectionType: "static_ip",
        ip: "192.0.2.10",
        mask: "255.255.255.0",
        gateway: "198.51.100.1",
        dns1: "1.1.1.1",
        mtu: 1500,
      }),
      version: v.version,
      confirm: "wan",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/same subnet/);
    expect(deco.sent).toHaveLength(0);
  });
});

const dynamicRead = (over: Record<string, unknown> = {}) => {
  const r = structuredClone(fixtures.reads.get(0x4004)) as any;
  r.wan.dial_type = "dynamic_ip";
  delete r.wan.user_info;
  Object.assign(r.wan, over);
  return r;
};
const staticRead = () =>
  dynamicRead({
    dial_type: "static_ip",
    ip_info: {
      ip: "198.51.100.20",
      mask: "255.255.255.0",
      gateway: "198.51.100.1",
      dns1: "9.9.9.9",
      dns2: "",
    },
  });
const manualRead = () =>
  dynamicRead({
    enable_auto_dns: false,
    ip_info: {
      ip: "198.51.100.20",
      mask: "255.255.255.0",
      gateway: "198.51.100.1",
      dns1: "9.9.9.9",
      dns2: "1.0.0.1",
    },
  });

describe("the gate checks IPV4_SET against the Deco's own reads", () => {
  const forward = (wan: object) => ({
    area: "wan",
    write: "IPV4_SET",
    read: "IPV4_GET",
    body: { operation: "set" as const, params: { wan } },
    paths: Object.keys(wan).map((k) => `wan.${k}`),
    disruptive: true,
    confirm: "wan",
    restore: () => ({ operation: "set" as const, params: { wan: {} } }),
    allowNewKeys: true,
  });
  const done = async (
    g: Awaited<ReturnType<typeof mk>>["gate"],
    spec: ReturnType<typeof forward>,
  ) => (await g.submit(spec).finished) as { state: string; error: string | null };

  it("never sends a change of connection type, even with unverified shapes allowed", async () => {
    const { gate, deco } = await mk();
    const job = await done(
      gate,
      forward({
        dial_type: "static_ip",
        mtu_size: 1500,
        ip_info: {
          ip: "198.51.100.20",
          mask: "255.255.255.0",
          gateway: "198.51.100.1",
          dns1: "9.9.9.9",
        },
      }),
    );
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/type-change/);
    expect(deco.sent).toHaveLength(0);
  });

  it("the state check refuses a weak shape by itself, even if the policy let it through", async () => {
    const { gate, deco, gateDeps } = await mk();
    // Pass the policy (allowUnverified at submit), then drop it before the job reaches its state check.
    const s = gate.submit(
      forward({
        dial_type: "pppoe",
        support_mtu_size: true,
        enable_auto_dns: true,
        mtu_size: 1400,
      }),
    );
    gateDeps.allowUnverified = false;
    const job = (await s.finished) as { state: string; error: string | null };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/IPV4_SET shape mtu is below m4-verified/);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a static address inside the Deco's LAN subnet, nothing sent", async () => {
    const { gate, deco } = await mk({ initial: { IPV4_GET: staticRead() } });
    const job = await done(
      gate,
      forward({
        dial_type: "static_ip",
        mtu_size: 1500,
        ip_info: {
          ip: "192.168.68.50",
          mask: "255.255.255.0",
          gateway: "192.168.68.254",
          dns1: "9.9.9.9",
        },
      }),
    );
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/inside the LAN subnet/);
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a body that is not a whole template", async () => {
    const { gate } = await mk();
    for (const wan of [{ support_mtu_size: false }, { ip_info: {} }, { mtu_size: 1400 }]) {
      expect(() => gate.check(forward(wan))).toThrow(/unknown body/);
    }
  });
});

describe("restores and credentials on the fake", () => {
  it("static IP: the restore carries every address key, never enable_auto_dns", async () => {
    const { api, deco, gate } = await mk({ initial: { IPV4_GET: staticRead() } });
    const v = await view(api);
    await save(api, {
      kind: "settings",
      settings: form(v, { dns1: "1.1.1.1" }),
      version: v.version,
      confirm: "wan",
    });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    await api("/api/jobs/1/revert", { method: "POST" });
    await until(() => deco.sent.length === 2);
    expect(deco.sent[1]!.body.params).toEqual({
      wan: {
        dial_type: "static_ip",
        support_mtu_size: true,
        mtu_size: 1480,
        ip_info: {
          ip: "198.51.100.20",
          mask: "255.255.255.0",
          gateway: "198.51.100.1",
          dns1: "9.9.9.9",
          dns2: "",
        },
      },
    });
    expect(deco.get("IPV4_GET").wan.ip_info.dns1).toBe("9.9.9.9");
  });

  for (const replace of [false, true]) {
    it(`Manual DNS comes back with its servers after Auto (${replace ? "replacing" : "merging"} Deco)`, async () => {
      const { api, deco, gate } = await mk({
        initial: { IPV4_GET: manualRead() },
        deco: { replace },
      });
      const v = await view(api);
      await save(api, {
        kind: "settings",
        settings: form(v, { autoDns: true }),
        version: v.version,
        confirm: "wan",
      });
      await until(() => deco.sent.length === 1);
      await gate.settled();
      expect((await (await api("/api/jobs/1")).json()) as object).toMatchObject({ state: "done" });
      await api("/api/jobs/1/revert", { method: "POST" });
      await until(() => deco.sent.length === 2);
      expect(deco.sent[1]!.body.params).toEqual({
        wan: {
          dial_type: "dynamic_ip",
          support_mtu_size: true,
          enable_auto_dns: false,
          mtu_size: 1480,
          ip_info: { dns1: "9.9.9.9", dns2: "1.0.0.1" },
        },
      });
      await gate.settled();
      await until(() => deco.get("IPV4_GET").wan.enable_auto_dns === false);
      expect(deco.get("IPV4_GET").wan.ip_info).toMatchObject({ dns1: "9.9.9.9", dns2: "1.0.0.1" });
    });
  }

  it("a PPPoE ping write that wipes keys it did not name fails the job and stops writes", async () => {
    const { api, deco, gate } = await mk({ deco: { replace: true } });
    const v = await view(api);
    await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm: "wan" });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    const job = (await (await api("/api/jobs/1")).json()) as { state: string; error: string };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/PPPoE check failed/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
  });

  it("a PPPoE ping write on a merging Deco passes the guard", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm: "wan" });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    expect(await (await api("/api/jobs/1")).json()).toMatchObject({ state: "done" });
  });

  it("a replacing Deco on a Dynamic IP line still restores Ignore Ping", async () => {
    const { api, deco, gate } = await mk({
      initial: { IPV4_GET: dynamicRead() },
      deco: { replace: true },
    });
    const v = await view(api);
    await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm: "wan" });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    await api("/api/jobs/1/revert", { method: "POST" });
    await until(() => deco.sent.length === 2);
    expect(deco.get("IPV4_GET").wan.enable_ping).toBe(true);
  });

  it("a PPPoE write that loses the stored account stops writes and says to re-enter it in the Deco app", async () => {
    const { api, deco, gate } = await mk({
      deco: { afterSet: (get) => (get("INTERNET_GET").ipv4.user_info.password = "") },
    });
    const v = await view(api);
    await save(api, {
      kind: "settings",
      settings: form(v, { autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
      version: v.version,
      confirm: "wan",
    });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    const job = (await (await api("/api/jobs/1")).json()) as { state: string; error: string };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/PPPoE check failed: the stored PPPoE account changed/);
    expect(job.error).toMatch(/Deco app/);
    expect(job.error).not.toContain(SECRET);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    // a lost account cannot be put back by a write: nothing more is sent
    expect(deco.sent).toHaveLength(1);
  });

  it("a PPPoE line that never reconnects fails the job and stops writes", async () => {
    const { api, deco, gate } = await mk({
      deco: { afterSet: (get) => (get("INTERNET_GET").ipv4.dial_status = "disconnected") },
    });
    const v = await view(api);
    await save(api, {
      kind: "settings",
      settings: form(v, { autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
      version: v.version,
      confirm: "wan",
    });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    const job = (await (await api("/api/jobs/1")).json()) as { state: string; error: string };
    expect(job).toMatchObject({ state: "failed" });
    expect(job.error).toMatch(/not connected/);
    expect(policyRepo.stopped(t.db)).toBeTruthy();
    // a line that is only down gets its settings from before back, then writes stop
    expect(deco.sent).toHaveLength(2);
  });

  it("the PPPoE check does not read while there is no link and the port is shut", async () => {
    const { api, gate, link } = await mk();
    const v = await view(api);
    link.dropAfterReadBack = 2;
    await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm: IPV4_CONFIRM });
    await gate.settled();
    expect(link.readsWhileShut).toBe(0);
    expect(link.shutPolls).toBe(0);
  });

  it("a port shut during the PPPoE check is waited out, not counted as tries", async () => {
    // Shut after the first read-back, for more probes than the check has tries (3).
    const { api, gate, link } = await mk();
    const v = await view(api);
    link.dropAfterReadBack = limits.wanPppoeCheckTries + 4;
    await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm: IPV4_CONFIRM });
    await gate.settled();
    expect(await (await api("/api/jobs/1")).json()).toMatchObject({ state: "done" });
  });

  it("the whole PPPoE check ends by wanPppoeCheckMaxMs, so the revert still goes out", async () => {
    const restoreTries = overrideLimits({ wanPppoeCheckTries: 1_000, wanPppoeCheckMaxMs: 60 });
    try {
      const { api, deco, gate } = await mk({
        deco: { afterSet: (get) => (get("INTERNET_GET").ipv4.dial_status = "disconnected") },
      });
      const v = await view(api);
      const t0 = Date.now();
      await save(api, { kind: "ping", ignorePing: false, version: v.version, confirm: "wan" });
      await until(() => deco.sent.length === 2);
      expect(Date.now() - t0).toBeLessThan(1_500);
      await gate.settled();
    } finally {
      restoreTries();
    }
  });

  it("an intact PPPoE account passes the check and the job is done", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    await save(api, {
      kind: "settings",
      settings: form(v, { autoDns: false, dns1: "1.1.1.1", dns2: "9.9.9.9" }),
      version: v.version,
      confirm: "wan",
    });
    await until(() => deco.sent.length === 1);
    await gate.settled();
    expect(await (await api("/api/jobs/1")).json()).toMatchObject({ state: "done" });
    expect(policyRepo.stopped(t.db)).toBeFalsy();
  });
});
