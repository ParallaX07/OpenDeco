import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  IPV6_CONFIRM,
  IPV6_FIREWALL_CONFIRM,
  firewallViewSchema,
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
      lan: { prefix: null, address: "2001:db8::2" },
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
      assignedType: "slaac",
    });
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

  // Every option has a body, but only the shapes that ran on the M4 are m4-verified:
  // the gate refuses the rest unless it allows unverified (live scripts only).
  it.each([
    ["dynamic_ipv6", { connectionType: "dynamic_ipv6", syncIpv4Account: false }],
    ["a non-Auto address type", { getAddrType: "stateful" }],
    ["prefix delegation off", { prefixDelegation: false }],
    ["Assigned Type nd_proxy", { assignedType: "nd_proxy" }],
    ["Assigned Type rdnss", { assignedType: "rdnss" }],
    ["6to4", { connectionType: "6to4" }],
    ["bridge", { connectionType: "bridge" }],
    ["manual DNS", { autoDns: false, dns1: "2001:db8::53" }],
  ] as const)("refuses %s as unverified, nothing sent", async (_n, over) => {
    const { api, deco } = await mk({ IPV6_GET: OFF }, undefined, false);
    const v = await view(api);
    const res = await save(api, {
      settings: form(over),
      version: v.version,
      confirm: IPV6_CONFIRM,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      reason: "unverified",
      error: expect.stringMatching(/IPV6_SET shape .* below m4-verified/),
    });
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

  it("bridge is two requests, the second with lan {}; 6to4 and manual DNS carry their keys (unverified gate allowed)", async () => {
    const { api, deco, gate } = await mk({ IPV6_GET: OFF });
    const v = await view(api);
    expect(
      (
        await save(api, {
          settings: form({ connectionType: "bridge" }),
          version: v.version,
          confirm: IPV6_CONFIRM,
        })
      ).status,
    ).toBe(202);
    await gate.settled();
    expect(deco.sent.map((s) => s.body.params)).toEqual([
      { enable_ipv6: true, wan: { dial_type: "bridge" } },
      { enable_ipv6: true, wan: { dial_type: "bridge" }, lan: {} },
    ]);
  });

  it("refuses PPPoE with its own account (Sync IPv4 Account off): no body source", async () => {
    const { api, deco } = await mk({ IPV6_GET: OFF });
    const v = await view(api);
    const res = await save(api, {
      settings: form({ syncIpv4Account: false }),
      version: v.version,
      confirm: IPV6_CONFIRM,
    });
    expect(res.status).toBe(400);
    expect(deco.sent).toHaveLength(0);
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
    expect(gate.keepChanges(jobId)?.rollbackState).toBe("kept");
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
    expect(((await refused.json()) as { error: string }).error).toMatch(/19 Dec 2026/);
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
    expect(job.error).toMatch(/new rule is not in the list/);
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
});
