import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  IPV6_CONFIRM,
  IPV6_FIREWALL_CONFIRM,
  firewallViewSchema,
  ipv6ClientsViewSchema,
  ipv6ViewSchema,
  type Ipv6Settings,
} from "../../../shared/schemas/ipv6.ts";
import { createApp } from "../../app.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { FIXTURES_DIR, loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort, WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { createGate } from "../../gate/jobs.ts";
import { createLockout } from "../../gate/lockout.ts";
import { authed, login, panelEnv, stubSession } from "../../testing/panel.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { snapshotsRepo } from "../../repos/snapshotsRepo.ts";

const fixtures = loadFixtures();
const OFF = JSON.parse(
  readFileSync(join(FIXTURES_DIR, "variants/0x4006_IPV6_GET.off.json"), "utf8"),
);

// An in-memory Deco: reads from the fixtures; IPV6_SET replaces the top-level
// keys it carries; the firewall add/remove edit the list (ids assigned here).
function memoryDeco(initial: Record<string, unknown> = {}) {
  // refuseWrite: the Nth write (1-based) is refused by the Deco (error_code != 0).
  const flags = { ignoreWrites: false, mangleAddName: false, refuseWrite: 0 };
  const state = new Map<string, any>();
  const sent: { name: string; body: WriteBody }[] = [];
  const get = (name: string) => {
    if (!state.has(name))
      state.set(name, structuredClone(initial[name] ?? fixtures.reads.get(getEntry(name)!.opcode)));
    return state.get(name);
  };
  let nextId = 100;
  const port: RouterPort = {
    async read(name) {
      await Promise.resolve();
      return structuredClone(get(name));
    },
    async write(name, body) {
      sent.push({ name, body: structuredClone(body) });
      if (flags.refuseWrite === sent.length) {
        throw Object.assign(new Error("error_code 1: invalid args"), {
          name: "RouterRejectedError",
        });
      }
      if (flags.ignoreWrites) return;
      if (name === "IPV6_SET") Object.assign(get("IPV6_GET"), structuredClone(body.params));
      if (name === "IPV6_FIREWALL_LIST_ADD") {
        const l = get("IPV6_FIREWALL_LIST_GET");
        for (const e of body.params.firewall_list as object[])
          l.firewall_list.push({
            id: String(nextId++),
            ...e,
            ...(flags.mangleAddName && { name: "eA==" }),
          });
      }
      if (name === "IPV6_FIREWALL_LIST_MODIFY") {
        const l = get("IPV6_FIREWALL_LIST_GET");
        const [e] = body.params.firewall_list as { id: string }[];
        l.firewall_list = l.firewall_list.map((r: { id: string }) => (r.id === e!.id ? e : r));
      }
      if (name === "IPV6_FIREWALL_LIST_REMOVE") {
        const l = get("IPV6_FIREWALL_LIST_GET");
        const ids = (body.params.firewall_list as { id: string }[]).map((e) => e.id);
        l.firewall_list = l.firewall_list.filter((e: { id: string }) => !ids.includes(e.id));
      }
    },
  };
  return { port, sent, state, get, flags };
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
  });
});
afterEach(() => {
  restore();
  t.cleanup();
});

async function mk(
  initial: Record<string, unknown> = {},
  enabledAreas: string[] = ["ipv6", "ipv6-firewall"],
  allowUnverified = true, // tests only
) {
  const deco = memoryDeco(initial);
  const session = stubSession();
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: deco.port,
    session: { status: () => session.status() as never, probeReachable: async () => true },
    lockout: createLockout(),
    enabledAreas,
    allowUnverified,
  });
  const app = createApp(await panelEnv(), { db: t.db, port: deco.port, session, gate });
  const api = authed(app, await login(app));
  return { app, api, deco, gate };
}

const form = (over: Partial<Ipv6Settings> = {}): Ipv6Settings => ({
  enabled: true,
  connectionType: "pppoev6",
  syncIpv4Account: true,
  username: "",
  password: "",
  getAddrType: "auto",
  prefixDelegation: true,
  autoDns: true,
  dns1: "",
  dns2: "",
  assignedType: "slaac",
  ...over,
});

async function view(api: Awaited<ReturnType<typeof mk>>["api"]) {
  return ipv6ViewSchema.parse(await (await api("/api/ipv6")).json());
}
async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
}
const save = (api: Awaited<ReturnType<typeof mk>>["api"], body: unknown) =>
  api("/api/ipv6/settings", { method: "POST", body });

describe("GET /api/ipv6", () => {
  it("needs a panel login", async () => {
    const { app } = await mk();
    expect((await app.request("/api/ipv6")).status).toBe(401);
  });

  it("shows the M4's on-read: status, settings and a version token, never the raw read", async () => {
    const { api } = await mk();
    const v = await view(api);
    expect(v).toMatchObject({
      enabled: true,
      status: { connectionType: "pppoev6", address: "2001:db8::1" },
      lan: { prefix: "2001:db8::3", address: "2001:db8::2" },
      settings: { enabled: true, connectionType: "pppoev6", syncIpv4Account: true },
    });
    expect(v.version).toMatch(/^[0-9a-f]{64}$/);
    expect(v).not.toHaveProperty("read");
  });

  it("never serves PPPoE credentials, in any response", async () => {
    const on = structuredClone(fixtures.reads.get(0x4006)) as any;
    on.wan.user_info = { username: "pppoe-user-zz", password: "pppoe-pass-zz" };
    on.wan.password = "pppoe-pass-zz";
    const { api } = await mk({ IPV6_GET: on }, undefined, false);
    const bodies = [
      await (await api("/api/ipv6")).text(),
      await (await api("/api/ipv6/firewall")).text(),
    ];
    // a refused save too
    const v = await view(api);
    const res = await save(api, {
      settings: form({ getAddrType: "stateful" }),
      version: v.version,
      confirm: IPV6_CONFIRM,
    });
    bodies.push(await res.text());
    for (const b of bodies) expect(b).not.toMatch(/pppoe-(user|pass)-zz|user_info|password/);
  });

  it("while off, seeds the form from the last saved on-read; none saved leaves it unseeded", async () => {
    const { api } = await mk({ IPV6_GET: OFF });
    expect((await view(api)).seed).toBeNull();
    snapshotsRepo.insert(t.db, {
      opcode: 0x4006,
      name: "IPV6_GET",
      json: fixtures.reads.get(0x4006),
      readAt: 1,
      firmware: "1.8.2",
    });
    snapshotsRepo.insert(t.db, {
      opcode: 0x4006,
      name: "IPV6_GET",
      json: OFF,
      readAt: 2,
      firmware: "1.8.2",
    });
    const v = await view(api);
    expect(v.settings).toMatchObject({ enabled: false });
    expect(v.seed).toMatchObject({
      enabled: true,
      connectionType: "pppoev6",
      syncIpv4Account: true,
      username: "",
      assignedType: "slaac",
    });
    expect(v.seed).not.toHaveProperty("password");
  });

  it("an on-read missing a key the type sends shows no form and no defaults", async () => {
    const on = structuredClone(fixtures.reads.get(0x4006)) as any;
    delete on.wan.enable_prefix_delegation;
    const { api } = await mk({ IPV6_GET: on });
    const v = await view(api);
    expect(v.settings).toBeNull();
    expect(v.settingsNote).toMatch(/enable_prefix_delegation/);
  });

  it("shows IPv6 off with form defaults", async () => {
    const { api } = await mk({ IPV6_GET: OFF });
    expect(await view(api)).toMatchObject({ enabled: false, settings: { enabled: false } });
  });
});

describe("POST /api/ipv6/settings", () => {
  it("is refused while the ipv6 area is off, nothing sent", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF }, []);
    const v = await view(api);
    const res = await save(api, { settings: form(), version: v.version, confirm: IPV6_CONFIRM });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "area_off" });
    expect(deco.sent).toHaveLength(0);
  });

  it("is refused without the typed word", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF });
    const v = await view(api);
    const res = await save(api, { settings: form(), version: v.version, confirm: "yes" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: "unconfirmed" });
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses a form based on an older read (route check)", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF });
    const res = await save(api, {
      settings: form(),
      version: "0".repeat(64),
      confirm: IPV6_CONFIRM,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "stale" });
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses when the Deco changed after the cached read (gate expectedBefore)", async () => {
    const { api, deco, gate } = await mk({ IPV6_GET: OFF });
    const v = await view(api); // primes the read cache
    deco.get("IPV6_GET").enable_ipv6 = true; // the Deco changed behind the cache
    deco.get("IPV6_GET").lan = { assigned_type: "slaac" };
    const res = await save(api, { settings: form(), version: v.version, confirm: IPV6_CONFIRM });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as {
      error: string;
      state: string;
    };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/changed since the body was built/);
    expect(deco.sent).toHaveLength(0);
  });

  // Every option has a body, but only the shapes that ran on the M4 are m4-verified. The
  // panel sends the rest only with acceptUnverified (2026-12-20); the gate here
  // is the panel's own (no allowUnverified).
  const UNTESTED = [
    ["dynamic_ipv6", { connectionType: "dynamic_ipv6" }, /Internet Connection Type: Dynamic IP/],
    ["a non-Auto address type", { getAddrType: "stateful" }, /Get IPv6 Address: Stateful/],
    ["prefix delegation off", { prefixDelegation: false }, /Prefix Delegation: Off/],
    ["Assigned Type nd_proxy", { assignedType: "nd_proxy" }, /Assigned Type: ND proxy/],
    ["Assigned Type rdnss", { assignedType: "rdnss" }, /Assigned Type: SLAAC\+RDNSS/],
    ["6to4", { connectionType: "6to4" }, /6to4 Tunnel/],
    ["bridge", { connectionType: "bridge" }, /Internet Connection Type: Bridge/],
    ["manual DNS", { autoDns: false, dns1: "2001:db8::53" }, /DNS Address: Manual/],
    [
      "PPPoE with its own account",
      { syncIpv4Account: false, username: "isp-user", password: "pppoe-pass-zz" },
      /Sync IPv4 Account: Off/,
    ],
  ] as const;

  it.each(UNTESTED)(
    "refuses %s without acceptUnverified, names it, nothing sent",
    async (_n, over, named) => {
      const { api, deco } = await mk({ IPV6_GET: OFF }, undefined, false);
      const v = await view(api);
      const res = await save(api, {
        settings: form(over),
        version: v.version,
        confirm: IPV6_CONFIRM,
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { reason: string; error: string };
      expect(body.reason).toBe("unverified");
      expect(body.error).toMatch(/^Untested on your Deco: /);
      expect(body.error).toMatch(named);
      expect(deco.sent).toHaveLength(0);
    },
  );

  // The body each untested option sends from IPv6 off on the M4 ("older + lan": two
  // requests, the second with lan), per the app's InternetIPv6SettingFragment x2/y2/z2/A2.
  const WAN_PPPOE = {
    dial_type: "pppoev6",
    enable_auto_dns: true,
    get_addr_type: "auto",
    enable_prefix_delegation: true,
    enable_share_ipv4: true,
  };
  it.each([
    [
      "dynamic_ipv6",
      { connectionType: "dynamic_ipv6" },
      {
        dial_type: "dynamic_ipv6",
        enable_auto_dns: true,
        get_addr_type: "auto",
        enable_prefix_delegation: true,
      },
      { assigned_type: "slaac" },
    ],
    [
      "stateful",
      { getAddrType: "stateful" },
      { ...WAN_PPPOE, get_addr_type: "stateful" },
      { assigned_type: "slaac" },
    ],
    [
      "PD off",
      { prefixDelegation: false },
      { ...WAN_PPPOE, enable_prefix_delegation: false },
      { assigned_type: "slaac" },
    ],
    ["nd_proxy", { assignedType: "nd_proxy" }, WAN_PPPOE, { assigned_type: "nd_proxy" }],
    [
      "6to4 with manual DNS",
      { connectionType: "6to4", autoDns: false, dns1: "2001:db8::53", dns2: "" },
      { dial_type: "6to4", enable_auto_dns: false, ip_info: { dns1: "2001:db8::53", dns2: "" } },
      { assigned_type: "slaac" },
    ],
    ["bridge", { connectionType: "bridge" }, { dial_type: "bridge" }, {}],
    [
      "PPPoE with its own account (switching in: both fields, base64)",
      { syncIpv4Account: false, username: "isp-user", password: "pppoe-pass-zz" },
      {
        ...WAN_PPPOE,
        enable_share_ipv4: false,
        user_info: {
          username: Buffer.from("isp-user").toString("base64"),
          password: Buffer.from("pppoe-pass-zz").toString("base64"),
        },
      },
      { assigned_type: "slaac" },
    ],
  ] as const)(
    "with acceptUnverified, %s is sent as the app's body in one job",
    async (_n, over, wan, lan) => {
      const { api, deco, gate } = await mk({ IPV6_GET: OFF }, undefined, false);
      const v = await view(api);
      const res = await save(api, {
        settings: form(over as Partial<Ipv6Settings>),
        version: v.version,
        confirm: IPV6_CONFIRM,
        acceptUnverified: true,
      });
      expect(res.status).toBe(202);
      await gate.settled();
      expect(deco.sent.map((x) => x.body.params)).toEqual([
        { enable_ipv6: true, wan },
        { enable_ipv6: true, wan, lan },
      ]);
    },
  );

  it("a tested change from an untested state needs acceptance too: its undo sends that state", async () => {
    const rdnss = structuredClone(fixtures.reads.get(0x4006)) as any;
    rdnss.lan.assigned_type = "rdnss";
    const { api, deco, gate } = await mk({ IPV6_GET: rdnss }, undefined, false);
    const v = await view(api);
    const req = { settings: form(), version: v.version, confirm: IPV6_CONFIRM };
    const res = await save(api, req);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /Assigned Type: SLAAC\+RDNSS \(to put back if it fails\)/,
    );
    expect(deco.sent).toHaveLength(0);
    expect((await save(api, { ...req, acceptUnverified: true })).status).toBe(202);
    await gate.settled();
    expect(deco.sent).toHaveLength(2);
  });

  it("acceptUnverified still needs the typed word: nothing sent", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF }, undefined, false);
    const v = await view(api);
    const res = await save(api, {
      settings: form({ connectionType: "dynamic_ipv6" }),
      version: v.version,
      confirm: "nope",
      acceptUnverified: true,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "unverified" });
    expect(deco.sent).toHaveLength(0);
  });

  it("the verified shape still goes through a gate that refuses unverified ones", async () => {
    const { api, deco, gate } = await mk({ IPV6_GET: OFF }, undefined, false);
    const v = await view(api);
    const res = await save(api, { settings: form(), version: v.version, confirm: IPV6_CONFIRM });
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent).toHaveLength(2);
  });

  it("PPPoE with its own account needs the password when the Deco has none for IPv6", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF }, undefined, false);
    const v = await view(api);
    const res = await save(api, {
      settings: form({ syncIpv4Account: false, username: "isp-user", password: "" }),
      version: v.version,
      confirm: IPV6_CONFIRM,
      acceptUnverified: true,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/Password/);
    expect(deco.sent).toHaveLength(0);
  });

  // The Deco already runs PPPoE IPv6 with its own account (the username as the read has it).
  const OWN = {
    enable_ipv6: true,
    wan: {
      dial_type: "pppoev6",
      get_addr_type: "auto",
      enable_prefix_delegation: true,
      enable_auto_dns: true,
      enable_share_ipv4: false,
      user_info: { username: Buffer.from("isp-user").toString("base64") },
      ip_info: { ip: "2001:db8::1", dns1: "", dns2: "" },
    },
    lan: { assigned_type: "slaac", ip: "2001:db8::2", prefix: "" },
  };

  it("serves the own-account username, never a password key", async () => {
    const { api } = await mk({ IPV6_GET: OWN });
    const res = await api("/api/ipv6");
    const text = await res.text();
    expect(text).not.toMatch(/password/);
    expect(ipv6ViewSchema.parse(JSON.parse(text)).settings).toMatchObject({
      syncIpv4Account: false,
      username: "isp-user",
    });
  });

  it("from the same own account, sends only what changed (the app's z2), and the undo sends none", async () => {
    const { api, deco, gate } = await mk({ IPV6_GET: OWN }, undefined, false);
    const v = await view(api);
    const same = { syncIpv4Account: false, username: "isp-user", password: "" };
    const res = await save(api, {
      settings: form({ ...same, prefixDelegation: false }),
      version: v.version,
      confirm: IPV6_CONFIRM,
      acceptUnverified: true,
    });
    expect(res.status).toBe(202);
    await gate.settled();
    const wan = { ...WAN_PPPOE, enable_prefix_delegation: false, enable_share_ipv4: false };
    expect(deco.sent.map((x) => x.body.params)).toEqual([
      { enable_ipv6: true, wan },
      { enable_ipv6: true, wan, lan: { assigned_type: "slaac" } },
    ]);
    // A new password alone: only the password.
    const { jobId } = (await res.json()) as { jobId: number };
    await api(`/api/jobs/${jobId}/revert`, { method: "POST" });
    await gate.settled();
    expect(JSON.stringify(deco.sent.slice(2))).not.toMatch(/user_info/);
  });

  it("from the same own account, a new username or password is refused: the old one could not be put back", async () => {
    const { api, deco } = await mk({ IPV6_GET: OWN }, undefined, false);
    const v = await view(api);
    for (const over of [
      { username: "isp-user", password: "new-pass-zz" },
      { username: "other-user", password: "" },
    ]) {
      const res = await save(api, {
        settings: form({ syncIpv4Account: false, ...over }),
        version: v.version,
        confirm: IPV6_CONFIRM,
        acceptUnverified: true,
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ reason: "no_undo" });
    }
    expect(deco.sent).toHaveLength(0);
  });

  it("refuses to leave an own account it could not put back (the password is never read)", async () => {
    const { api, deco } = await mk({ IPV6_GET: OWN }, undefined, false);
    const v = await view(api);
    const res = await save(api, {
      settings: form({ connectionType: "dynamic_ipv6" }),
      version: v.version,
      confirm: IPV6_CONFIRM,
      acceptUnverified: true,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "no_undo" });
    expect(deco.sent).toHaveLength(0);
  });

  it("a password the IPV6_GET read carries never reaches a view, the version token, SQLite or the logs", async () => {
    const logs: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((k) => {
      const orig = console[k];
      console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
      return () => void (console[k] = orig);
    });
    try {
      // The app reads cachePassword from IPV6_GET (i3): plain on the M4's IPv4, base64 here.
      const withPw = (pw: string) => ({
        ...OWN,
        wan: { ...OWN.wan, user_info: { ...OWN.wan.user_info, password: pw } },
      });
      const b64 = Buffer.from("read-pass-qq").toString("base64");
      const { api, deco, gate } = await mk({ IPV6_GET: withPw(b64) }, undefined, false);
      const text = await (await api("/api/ipv6")).text();
      expect(text).not.toMatch(/password|read-pass-qq/);
      expect(text).not.toContain(b64);
      const v = ipv6ViewSchema.parse(JSON.parse(text));
      // The token does not depend on the password (a hash of it could be guessed).
      deco.get("IPV6_GET").wan.user_info.password = "other";
      expect((await view(api)).version).toBe(v.version);
      // A change runs (snapshot saved); then the password is logged by a failing path.
      const res = await save(api, {
        settings: form({ syncIpv4Account: false, username: "isp-user", prefixDelegation: false }),
        version: v.version,
        confirm: IPV6_CONFIRM,
        acceptUnverified: true,
      });
      expect(res.status).toBe(202);
      await gate.settled();
      const { log } = await import("../../log.ts");
      log.error(`a read that failed: ${JSON.stringify(withPw(b64))}`);
      const dump = JSON.stringify(
        t.db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all()
          .map((r) =>
            t.db.$client.prepare(`SELECT * FROM "${(r as { name: string }).name}"`).all(),
          ),
      );
      for (const secret of ["read-pass-qq", b64]) {
        expect(dump).not.toContain(secret);
        expect(logs.join("\n")).not.toContain(secret);
      }
    } finally {
      for (const undo of spies) undo();
    }
  });

  it("a typed PPPoE password never reaches SQLite, the job API or the logs", async () => {
    const logs: string[] = [];
    const spies = (["log", "warn", "error"] as const).map((k) => {
      const orig = console[k];
      console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
      return () => void (console[k] = orig);
    });
    try {
      const { api, deco, gate } = await mk({ IPV6_GET: OFF }, undefined, false);
      deco.flags.refuseWrite = 1; // the router refuses: an error path that logs
      const v = await view(api);
      const res = await save(api, {
        settings: form({ syncIpv4Account: false, username: "isp-user", password: "pppoe-pass-zz" }),
        version: v.version,
        confirm: IPV6_CONFIRM,
        acceptUnverified: true,
      });
      expect(res.status).toBe(202);
      const { jobId } = (await res.json()) as { jobId: number };
      await gate.settled();
      // It was sent (base64), and refused by the router.
      expect(JSON.stringify(deco.sent)).toContain(Buffer.from("pppoe-pass-zz").toString("base64"));
      const secret = /pppoe-pass-zz|cHBwb2UtcGFzcy16eg/;
      const dump = JSON.stringify(
        t.db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all()
          .map((r) =>
            t.db.$client.prepare(`SELECT * FROM "${(r as { name: string }).name}"`).all(),
          ),
      );
      expect(dump).not.toMatch(secret);
      expect(await (await api(`/api/jobs/${jobId}`)).text()).not.toMatch(secret);
      expect(logs.join("\n")).not.toMatch(secret);
    } finally {
      for (const undo of spies) undo();
    }
  });

  it("turning IPv6 on sends the app's two requests as one job, verified after the last, then watched", async () => {
    const { api, deco, gate } = await mk({ IPV6_GET: OFF });
    const v = await view(api);
    const res = await save(api, { settings: form(), version: v.version, confirm: IPV6_CONFIRM });
    expect(res.status).toBe(202);
    const { jobId, jobIds } = (await res.json()) as { jobId: number; jobIds: number[] };
    expect(jobIds).toEqual([jobId]);
    await waitFor(() => deco.sent.length === 2);
    await gate.settled();
    expect(deco.sent.map((s) => Object.keys(s.body.params))).toEqual([
      ["enable_ipv6", "wan"],
      ["enable_ipv6", "wan", "lan"],
    ]);
    const rows = t.db.$client
      .prepare("SELECT state, requests_sent, rollback_state FROM write_jobs ORDER BY id")
      .all() as { state: string; requests_sent: number; rollback_state: string }[];
    expect(rows).toEqual([{ state: "done", requests_sent: 2, rollback_state: "pending" }]);
    // Reverting this one goes towards off: no word needed.
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as {
      rollback: { revertConfirm: string | null };
    };
    expect(job.rollback.revertConfirm).toBeNull();
    expect((await gate.keepChanges(jobId))?.rollbackState).toBe("kept");
    const after = await view(api);
    expect(after).toMatchObject({ enabled: true, settings: { connectionType: "pppoev6" } });
  });

  it("request 2 refused after request 1: the change is undone at once (IPv6 back off)", async () => {
    const { api, deco, gate } = await mk({ IPV6_GET: OFF });
    const v = await view(api);
    deco.flags.refuseWrite = 2;
    const res = await save(api, { settings: form(), version: v.version, confirm: IPV6_CONFIRM });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: number };
    await waitFor(() => deco.sent.length === 3);
    await gate.settled();
    expect(deco.sent.map((s) => s.body)).toEqual([
      expect.objectContaining({ params: expect.objectContaining({ enable_ipv6: true }) }),
      expect.objectContaining({ params: expect.objectContaining({ lan: expect.anything() }) }),
      { operation: "set", params: { enable_ipv6: false } },
    ]);
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as {
      state: string;
      error: string;
      rollback: { state: string; reason: string; restoreJobId: number };
    };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/request 2 of 2 failed/);
    expect(job.rollback).toMatchObject({ state: "reverted", reason: "partial" });
    const undo = (await (await api(`/api/jobs/${job.rollback.restoreJobId}`)).json()) as {
      state: string;
    };
    expect(undo.state).toBe("done");
    expect((await view(api)).enabled).toBe(false);
  });

  it("Revert of a turn-off turns IPv6 back on only with the typed word", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    const res = await save(api, {
      settings: form({ enabled: false }),
      version: v.version,
      confirm: IPV6_CONFIRM,
    });
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as {
      rollback: { state: string; revertConfirm: string | null };
    };
    expect(job.rollback).toMatchObject({ state: "pending", revertConfirm: IPV6_CONFIRM });
    const refused = await api(`/api/jobs/${jobId}/revert`, { method: "POST", body: {} });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toMatch(/can cut the internet/);
    expect(deco.sent).toHaveLength(1);
    const ok = await api(`/api/jobs/${jobId}/revert`, {
      method: "POST",
      body: { confirm: IPV6_CONFIRM },
    });
    expect(ok.status).toBe(200);
    await waitFor(() => deco.sent.length === 3);
    await gate.settled();
    // The M4's two requests, in order, as one rollback job.
    expect(deco.sent.slice(1).map((s) => Object.keys(s.body.params))).toEqual([
      ["enable_ipv6", "wan"],
      ["enable_ipv6", "wan", "lan"],
    ]);
  });

  it("turning IPv6 off is one {enable_ipv6:false} body", async () => {
    const { api, deco, gate } = await mk();
    const v = await view(api);
    const res = await save(api, {
      settings: form({ enabled: false }),
      version: v.version,
      confirm: IPV6_CONFIRM,
    });
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent.map((s) => s.body)).toEqual([
      { operation: "set", params: { enable_ipv6: false } },
    ]);
  });
});

describe("IPv6 firewall", () => {
  const fw = async (api: Awaited<ReturnType<typeof mk>>["api"]) =>
    firewallViewSchema.parse(await (await api("/api/ipv6/firewall")).json());
  const rule = { ip: "2001:db8::10", port: 8080, protocol: "tcp", name: "web" };
  const post = (api: Awaited<ReturnType<typeof mk>>["api"], path: string, body: unknown) =>
    api(`/api/ipv6/firewall/${path}`, { method: "POST", body });

  it("lists the rules and the limit", async () => {
    const { api } = await mk();
    expect(await fw(api)).toMatchObject({ ipv6Enabled: true, limit: 32, rules: [] });
  });

  it("add and remove are refused while IPv6 is off (409), nothing sent", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF });
    const v = await fw(api);
    expect(v.ipv6Enabled).toBe(false);
    const add = await post(api, "add", { rule, basedOn: v.read, confirm: IPV6_FIREWALL_CONFIRM });
    expect(add.status).toBe(409);
    expect(await add.json()).toMatchObject({ reason: "ipv6_off" });
    const rm = await post(api, "remove", {
      id: "1",
      basedOn: v.read,
      confirm: IPV6_FIREWALL_CONFIRM,
    });
    expect(rm.status).toBe(409);
    expect(deco.sent).toHaveLength(0);
  });

  it("needs the ipv6-firewall word and the ipv6-firewall area", async () => {
    const a = await mk();
    const v = await fw(a.api);
    const bad = await post(a.api, "add", { rule, basedOn: v.read, confirm: "ipv6" });
    expect(bad.status).toBe(400);
    const off = await mk({}, ["ipv6"]);
    const ok = await post(off.api, "add", {
      rule,
      basedOn: v.read,
      confirm: IPV6_FIREWALL_CONFIRM,
    });
    expect(ok.status).toBe(409);
    expect(await ok.json()).toMatchObject({ reason: "area_off" });
  });

  it("a stale cached 'IPv6 on' does not let a rule through: the fresh read says off", async () => {
    const { api, deco } = await mk();
    const v = await fw(api); // primes the cache with IPv6 on
    deco.get("IPV6_GET").enable_ipv6 = false;
    const res = await post(api, "add", { rule, basedOn: v.read, confirm: IPV6_FIREWALL_CONFIRM });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "ipv6_off" });
    expect(deco.sent).toHaveLength(0);
  });

  it("an add whose rule does not read back as sent fails the job and stops writes", async () => {
    const { api, deco, gate } = await mk();
    const v = await fw(api);
    deco.flags.mangleAddName = true;
    const res = await post(api, "add", { rule, basedOn: v.read, confirm: IPV6_FIREWALL_CONFIRM });
    const { jobId } = (await res.json()) as { jobId: number };
    await gate.settled();
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as {
      state: string;
      error: string;
    };
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/rule as sent is not in the list/);
    expect(gate.writesStopped()).toBeTruthy();
  });

  it("adds a rule (name base64 on the wire, port an int) and removes it by id", async () => {
    const { api, deco, gate } = await mk();
    const v = await fw(api);
    const res = await post(api, "add", { rule, basedOn: v.read, confirm: IPV6_FIREWALL_CONFIRM });
    expect(res.status).toBe(202);
    await gate.settled();
    expect(deco.sent[0]!.body).toEqual({
      operation: "add",
      params: {
        firewall_list: [{ ip: "2001:db8::10", port: 8080, protocol: "tcp", name: "d2Vi" }],
      },
    });
    const listed = await fw(api);
    expect(listed.rules).toEqual([{ id: "100", ...rule }]);
    const rm = await post(api, "remove", {
      id: "100",
      basedOn: listed.read,
      confirm: IPV6_FIREWALL_CONFIRM,
    });
    expect(rm.status).toBe(202);
    await gate.settled();
    expect(deco.sent[1]!.body).toEqual({
      operation: "remove",
      params: { firewall_list: [{ id: "100" }] },
    });
    expect((await fw(api)).rules).toEqual([]);
  });

  it("runs without allowUnverified: the add and the remove are m4-verified", async () => {
    const { api, deco, gate } = await mk({}, ["ipv6-firewall"], false);
    const v = await fw(api);
    // The Deco stores the port as text; a second spelling of the address goes out canonical.
    const typed = { ...rule, ip: "2001:0DB8:0:0::10" };
    const add = await post(api, "add", {
      rule: typed,
      basedOn: v.read,
      confirm: IPV6_FIREWALL_CONFIRM,
    });
    expect(add.status).toBe(202);
    await gate.settled();
    expect((await fw(api)).rules).toEqual([{ id: "100", ...rule }]);
    const rm = await post(api, "remove", {
      id: "100",
      basedOn: (await fw(api)).read,
      confirm: IPV6_FIREWALL_CONFIRM,
    });
    expect(rm.status).toBe(202);
    await gate.settled();
    expect(gate.writesStopped()).toBeFalsy();
    expect(deco.sent).toHaveLength(2);
  });

  it.each(["udp", "all"])("sends a %s rule without allowUnverified", async (protocol) => {
    const { api, deco, gate } = await mk({}, ["ipv6-firewall"], false);
    const v = await fw(api);
    const res = await post(api, "add", {
      rule: { ...rule, protocol },
      basedOn: v.read,
      confirm: IPV6_FIREWALL_CONFIRM,
    });
    expect(res.status).toBe(202);
    await gate.settled();
    expect(gate.writesStopped()).toBeFalsy();
    expect(deco.sent[0]!.body).toMatchObject({ params: { firewall_list: [{ protocol }] } });
  });

  describe("editing a rule", () => {
    const rules = [
      { id: "0", ip: "2001:db8::9", port: "57352", protocol: "all", name: "eA==" },
      { id: "1", ip: "2001:db8::10", port: "8080", protocol: "tcp", name: "d2Vi" },
    ];
    const list = () => ({
      IPV6_FIREWALL_LIST_GET: { firewall_list_limit: 2, firewall_list: structuredClone(rules) },
    });
    const edited = { ...rule, port: 8081, protocol: "udp" };
    const edit = async (m: Awaited<ReturnType<typeof mk>>, over: object = {}) =>
      post(m.api, "edit", {
        id: "1",
        rule: edited,
        basedOn: (await fw(m.api)).read,
        confirm: IPV6_FIREWALL_CONFIRM,
        ...over,
      });

    it("is offered and accepted without allowUnverified", async () => {
      const m = await mk(list(), ["ipv6-firewall"], false);
      expect((await fw(m.api)).canEdit).toBe(true);
      expect((await edit(m)).status).toBe(202);
      await m.gate.settled();
      expect(m.deco.sent).toHaveLength(1);
    });

    it("stops writes when the Deco changes another rule too", async () => {
      const m = await mk(list());
      const send = m.deco.port.write.bind(m.deco.port);
      m.deco.port.write = async (...a) => {
        await send(...a);
        m.deco.get("IPV6_FIREWALL_LIST_GET").firewall_list[0].port = "1";
      };
      expect((await edit(m)).status).toBe(202);
      await m.gate.settled();
      expect(m.gate.writesStopped()?.reason).toMatch(/another rule changed/);
    });

    it("sends the whole rule with its id, also in a full list, and leaves the others", async () => {
      const m = await mk(list());
      expect((await edit(m)).status).toBe(202);
      await m.gate.settled();
      expect(m.gate.writesStopped()).toBeFalsy();
      expect(m.deco.sent[0]!.body).toEqual({
        operation: "edit",
        params: {
          firewall_list: [
            { id: "1", ip: "2001:db8::10", port: 8081, protocol: "udp", name: "d2Vi" },
          ],
        },
      });
      expect((await fw(m.api)).rules).toMatchObject([
        { id: "0", port: 57352 },
        { id: "1", ...edited },
      ]);
    });

    it("refuses an unknown id and a clash with another rule; a rename is no clash with itself", async () => {
      const m = await mk(list());
      expect((await edit(m, { id: "7" })).status).toBe(409);
      const clash = await edit(m, { rule: { ...rule, ip: "2001:db8::9", port: 57352 } });
      expect(await clash.json()).toMatchObject({ reason: "duplicate" });
      expect(m.deco.sent).toHaveLength(0);
      expect((await edit(m, { rule: { ...rule, name: "web 2" } })).status).toBe(202);
      await m.gate.settled();
    });
  });

  it("refuses an address off the Deco's network and a missing prefix, nothing sent", async () => {
    const { api, deco } = await mk();
    const v = await fw(api);
    const body = { rule: { ...rule, ip: "2001:db8:9::1" }, basedOn: v.read };
    const res = await post(api, "add", { ...body, confirm: IPV6_FIREWALL_CONFIRM });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: "outside_lan" });
    deco.get("IPV6_GET").lan.prefix = "";
    for (const [path, b] of [
      ["add", { rule }],
      ["remove", { id: "0" }],
    ] as const) {
      deco.get("IPV6_FIREWALL_LIST_GET").firewall_list = [{ id: "0", ip: "2001:db8::9" }];
      const now = { firewall_list_limit: 32, firewall_list: [{ id: "0", ip: "2001:db8::9" }] };
      const r = await post(api, path, { ...b, basedOn: now, confirm: IPV6_FIREWALL_CONFIRM });
      expect(r.status, path).toBe(409);
      expect(await r.json()).toMatchObject({ reason: "no_prefix" });
    }
    expect(deco.sent).toHaveLength(0);
  });

  it("a write that changes someone else's rule fails and stops writes", async () => {
    const other = { id: "0", ip: "2001:db8::9", port: "57352", protocol: "all", name: "eA==" };
    const list = { firewall_list_limit: 32, firewall_list: [other] };
    const { api, deco, gate } = await mk({ IPV6_FIREWALL_LIST_GET: list });
    const v = await fw(api);
    const send = deco.port.write.bind(deco.port);
    deco.port.write = async (...a) => {
      await send(...a);
      deco.get("IPV6_FIREWALL_LIST_GET").firewall_list[0].port = "1";
    };
    await post(api, "add", { rule, basedOn: v.read, confirm: IPV6_FIREWALL_CONFIRM });
    await gate.settled();
    expect(gate.writesStopped()?.reason).toMatch(/another rule changed/);
  });
});

describe("GET /api/ipv6/clients", () => {
  const b64 = (v: string) => Buffer.from(v).toString("base64");
  const list = async (initial: Record<string, unknown> = {}) => {
    const { api } = await mk(initial);
    const res = await api("/api/ipv6/clients");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(/MAC-|"mac"/);
    return ipv6ClientsViewSchema.parse(JSON.parse(text)).clients;
  };

  it("needs a panel login", async () => {
    const { app } = await mk();
    expect((await app.request("/api/ipv6/clients")).status).toBe(401);
  });

  it("lists each address of each device in the router's order, without MACs", async () => {
    expect(await list()).toEqual([
      { name: "Device-1", ip: "2001:db8::4", type: "computer" },
      { name: "Device-1", ip: "2001:db8::5", type: "computer" },
      { name: "Device-2", ip: "2001:db8::6", type: "phone" },
      { name: "Device-3", ip: "2001:db8::7", type: "tv" },
    ]);
  });

  it("keeps only addresses a rule could be added for, and tolerates odd entries", async () => {
    const client_list = [
      null,
      "junk",
      {},
      { ip: 5, name: 7 },
      { ip: "not-an-address" },
      { ip: "2001:db8:9::10", name: b64("off prefix") },
      { ip: "fe80::10", name: b64("link local") },
      { ip: "2001:db8::2", name: b64("deco lan") },
      { ip: "2001:db8::3", name: b64("deco prefix") },
      { ip: "2001:db8::1", name: b64("deco wan") },
      { ip: "2001:DB8:0:0::10", name: 7, client_type: 9, mac: "MAC-00000012" },
      { ip: "2001:db8::10", name: b64("duplicate") },
    ];
    expect(await list({ IPV6_CLIENT_LIST_GET: { client_list } })).toEqual([
      { name: "Unknown device", ip: "2001:db8::10", type: "other" },
    ]);
  });

  it("is empty without a prefix or with IPv6 off", async () => {
    const on = structuredClone(fixtures.reads.get(getEntry("IPV6_GET")!.opcode)) as {
      lan: { prefix: string };
    };
    on.lan.prefix = "";
    expect(await list({ IPV6_GET: on })).toEqual([]);
    expect(await list({ IPV6_GET: OFF })).toEqual([]);
  });
});
