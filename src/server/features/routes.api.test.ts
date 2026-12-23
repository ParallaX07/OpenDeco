import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  clientDetailViewSchema,
  clientsViewSchema,
  unavailableSchema,
} from "../../shared/schemas/clients.ts";
import { overviewViewSchema } from "../../shared/schemas/overview.ts";
import { createApp } from "../app.ts";
import { createReads } from "./reads.ts";
import type { SessionControl } from "../controlRoutes.ts";
import { makeTempDb } from "../db/testDb.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import type { RouterPort } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import { limits } from "../limits.ts";
import { authed, login, panelEnv, stubGate, stubSession } from "../testing/panel.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec("DELETE FROM sessions;");
});

const fixtures = loadFixtures();

// A fake port backed by the redacted fixtures that counts router reads.
function countingPort(patch: Record<string, (v: any) => unknown> = {}) {
  const counts = new Map<string, number>();
  const port: RouterPort = {
    async read(name) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
      await Promise.resolve();
      const raw = structuredClone(fixtures.reads.get(getEntry(name)!.opcode));
      return patch[name] ? patch[name]!(raw) : raw;
    },
    write: () => Promise.reject(new Error("read-only test port")),
  };
  return { port, counts, total: () => [...counts.values()].reduce((a, b) => a + b, 0) };
}

async function mk(opts: { port?: RouterPort; session?: SessionControl } = {}) {
  let clock = 1_000_000_000_000;
  const c = countingPort();
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: opts.port ?? c.port,
    session: opts.session ?? stubSession(),
    // With submit and check, every screen's routes are mounted. No test here writes.
    gate: {
      ...stubGate(t.db),
      submit: () => {
        throw new Error("read-only test");
      },
      check: () => {},
    },
    now: () => clock,
  });
  return {
    app,
    api: authed(app, await login(app)),
    advance: (ms: number) => void (clock += ms),
    counts: c.counts,
    total: c.total,
  };
}

const released = (state: "released_for_app" | "app_holds_session" | "login_locked") =>
  stubSession({
    status: () => ({ ...stubSession().status(), state, retryAt: 5 }),
  });

describe("auth", () => {
  it("needs a panel session", async () => {
    const { app } = await mk();
    for (const path of ["/api/overview", "/api/clients", "/api/clients/MAC-00000012"]) {
      expect((await app.request(path)).status).toBe(401);
    }
  });
});

describe("caching headers", () => {
  it("every /api response is no-store, errors included", async () => {
    const { api, app } = await mk();
    expect((await api("/api/overview")).headers.get("cache-control")).toBe("no-store");
    expect((await api("/api/nope")).headers.get("cache-control")).toBe("no-store");
    expect((await app.request("/api/overview")).headers.get("cache-control")).toBe("no-store");
  });
});

describe("GET /api/overview", () => {
  it("builds nodes, counts, WAN and speed from the fixtures", async () => {
    const { api } = await mk();
    const res = await api("/api/overview");
    expect(res.status).toBe(200);
    const v = overviewViewSchema.parse(await res.json());
    expect(v.stale).toBe(false);
    expect(v.internet).toMatchObject({
      status: "online",
      cablePlugged: true,
      connectType: "pppoe",
    });
    expect(v.wan).toEqual({ ip: "203.0.113.4", type: "pppoe" });
    // M4 room-key nicknames shown as words, main node first
    expect(v.nodes.map((n) => [n.name, n.role])).toEqual([
      ["Bedroom", "main"],
      ["Master Bedroom", "satellite"],
    ]);
    expect(v.nodes[0]).toMatchObject({
      backhaul: null,
      model: "M4R",
      clientCount: 2,
      downKBps: 72,
    });
    expect(v.nodes[1]).toMatchObject({
      clientCount: 2,
      backhaul: { type: "wired", band: null, signalLevel: null },
      upKBps: 37,
    });
    expect(v.clients).toEqual({ online: 4, total: 22 });
    // the four online clients: 0/0 + 6/8 + 33/3 + 0/0
    expect(v.speed).toEqual({ downKBps: 39, upKBps: 11 });
  });

  it("reports a wireless backhaul with band and signal", async () => {
    const c = countingPort({
      DEVICE_LIST_GET: (r) => {
        r.device_list[1].connection_type = ["band5"];
        return r;
      },
    });
    const { api } = await mk({ port: c.port });
    const v = overviewViewSchema.parse(await (await api("/api/overview")).json());
    expect(v.nodes[1]!.backhaul).toEqual({ type: "wireless", band: "5", signalLevel: 3 });
  });
});

describe("GET /api/clients", () => {
  it("lists online and offline clients with decoded names, node and band", async () => {
    const { api } = await mk();
    const v = clientsViewSchema.parse(await (await api("/api/clients")).json());
    expect(v.clients).toHaveLength(22);
    const phone = v.clients.find((c) => c.mac === "MAC-00000012")!;
    expect(phone).toMatchObject({
      name: "Device-4",
      type: "phone",
      online: true,
      ip: "192.168.68.100",
      nodeName: "Master Bedroom",
      band: "5",
      signalLevel: 3,
      signalDbm: -39,
      isMe: false,
    });
    const iot = v.clients.find((c) => c.mac === "MAC-00000013")!;
    expect(iot).toMatchObject({ type: "iot", downKBps: 6, upKBps: 8, nodeName: "Bedroom" });
    const off = v.clients.find((c) => c.mac === "MAC-00000010")!;
    expect(off).toMatchObject({
      online: false,
      ip: null,
      band: null,
      downKBps: null,
      nodeId: null,
    });
  });

  it("detail: one client, 404 for an unknown MAC", async () => {
    const { api } = await mk();
    const ok = clientDetailViewSchema.parse(await (await api("/api/clients/mac-00000012")).json());
    expect(ok.client.name).toBe("Device-4");
    expect((await api("/api/clients/MAC-99999999")).status).toBe(404);
  });
});

describe("read coalescing", () => {
  it("many concurrent and repeated requests inside the window make one router read each", async () => {
    const { api, counts, total, advance } = await mk();
    await Promise.all([
      ...Array.from({ length: 8 }, async () => api("/api/overview")),
      ...Array.from({ length: 8 }, async () => api("/api/clients")),
    ]);
    await api("/api/overview");
    await api("/api/clients/MAC-00000012");
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
    // overview and client reads, plus the detail's blocked, reservation, LAN, DHCP, QoS and Wi-Fi reads, and the Device Isolation switch (no lease read: only a new reservation needs it).
    expect(total()).toBe(13);

    // Past the fast window the fast reads refresh once; the slow IPV4_GET does not.
    advance(limits.fastPollMs + 1);
    await Promise.all(Array.from({ length: 5 }, async () => api("/api/overview")));
    expect(counts.get("CLIENT_LIST_GET")).toBe(2);
    expect(counts.get("DEVICE_LIST_GET")).toBe(2);
    expect(counts.get("IPV4_GET")).toBe(1);

    advance(limits.slowPollMs);
    await api("/api/overview");
    expect(counts.get("IPV4_GET")).toBe(2);
  });
  it("answers an expired screen at once, marked stale, and refreshes it once", async () => {
    const { api, counts, advance } = await mk();
    const view = async () => overviewViewSchema.parse(await (await api("/api/overview")).json());
    const first = await view();
    advance(limits.fastPollMs + 1);
    const old = await Promise.all([view(), view(), view()]);
    expect(old.map((v) => [v.stale, v.readAt])).toEqual(Array(3).fill([true, first.readAt]));
    expect(counts.get("CLIENT_LIST_GET")).toBe(2);
    expect((await view()).stale).toBe(false);
    expect(counts.get("CLIENT_LIST_GET")).toBe(2);
  });

  it("each screen reads only what it shows", async () => {
    for (const [path, reads] of [
      ["/api/blocked", ["BLOCKED_LIST_GET"]],
      [
        "/api/reservations",
        [
          "CLIENT_LIST_GET",
          "DEVICE_LIST_GET",
          "DHCP_GET",
          "IPV4_GET",
          "IP_RESERVATION_LIST_GET",
          "LAN_IP_GET",
        ],
      ],
      ["/api/client-isolation", ["CLIENT_ISOLATION_GET", "CLIENT_LIST_GET"]],
      [
        "/api/client-isolation/clear-all",
        [
          "BLOCKED_LIST_GET",
          "CLIENT_LIST_GET",
          "DEVICE_LIST_GET",
          "DHCP_GET",
          "IPV4_GET",
          "IP_RESERVATION_LIST_GET",
          "LAN_IP_GET",
        ],
      ],
    ] as const) {
      const { api, counts } = await mk();
      expect((await api(path)).status).toBe(200);
      expect([...counts.keys()].toSorted()).toEqual(reads);
    }
  });

  it("each card of a split screen reads only what it shows", async () => {
    for (const [path, reads] of [
      ["/api/overview/internet", ["INTERNET_GET", "IPV4_GET"]],
      ["/api/overview/nodes", ["DEVICE_LIST_GET"]],
      ["/api/wifi", ["WIRELESS_GET"]],
      ["/api/wifi/fast-roaming", ["FAST_ROAMING_GET"]],
      ["/api/wifi/beamforming", ["BEAMFORMING_GET"]],
      ["/api/wifi/schedule", ["WIFI_SCHEDULE_SETTINGS_GET"]],
    ] as const) {
      const { api, counts } = await mk();
      expect((await api(path)).status).toBe(200);
      expect([...counts.keys()].toSorted()).toEqual(reads);
    }
  });

  // One read never answers until released: the cards that do not show it answer before.
  it.each([
    ["CLIENT_LIST_GET", ["/api/overview/internet", "/api/overview/nodes"], "/api/clients"],
    ["INTERNET_GET", ["/api/overview/nodes", "/api/clients"], "/api/overview/internet"],
    ["WIFI_SCHEDULE_SETTINGS_GET", ["/api/wifi", "/api/wifi/beamforming"], "/api/wifi/schedule"],
    [
      "BANDWIDTH_GET",
      ["/api/clients/MAC-00000012/access", "/api/clients/MAC-00000012/meta"],
      "/api/clients/MAC-00000012",
    ],
    ["BLOCKED_LIST_GET", ["/api/client-isolation"], "/api/client-isolation/clear-all"],
  ] as const)("a slow %s holds back only the card that shows it", async (slow, others, held) => {
    const c = countingPort();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const port: RouterPort = {
      ...c.port,
      read: async (name, opts) => {
        if (name === slow) await gate;
        return c.port.read(name, opts);
      },
    };
    const { api } = await mk({ port });
    let answered = false;
    const last = Promise.resolve(api(held)).then((r) => ((answered = true), r.status));
    for (const path of others) expect((await api(path)).status, path).toBe(200);
    expect(answered).toBe(false);
    release();
    expect(await last).toBe(200);
  });

  it("app instances built per request (the dev server) share one read cache", async () => {
    const env = await panelEnv();
    const c = countingPort();
    const session = stubSession();
    const reads = createReads({ port: c.port, session, now: Date.now });
    // A fresh app per request, as vite.config.ts builds them.
    const fresh = () =>
      createApp(env, { db: t.db, port: c.port, session, gate: stubGate(t.db), reads });
    const cookie = await login(fresh());
    await Promise.all(
      Array.from({ length: 6 }, async (_, i) =>
        authed(fresh(), cookie)(i % 2 ? "/api/clients" : "/api/overview"),
      ),
    );
    for (const [name, n] of c.counts) expect(n, name).toBe(1);
  });
});

describe("session unavailable", () => {
  it("serves the last cached data as stale", async () => {
    let session = stubSession();
    const { api, advance, counts } = await mk({
      session: { ...stubSession(), status: () => session.status() },
    });
    expect(overviewViewSchema.parse(await (await api("/api/overview")).json()).stale).toBe(false);
    session = released("released_for_app");
    advance(limits.slowPollMs + 1);
    const res = await api("/api/overview");
    expect(res.status).toBe(200);
    const v = overviewViewSchema.parse(await res.json());
    expect(v.stale).toBe(true);
    expect(v.nodes).toHaveLength(2);
    expect(counts.get("CLIENT_LIST_GET")).toBe(1);
  });

  it.each(["released_for_app", "app_holds_session", "login_locked"] as const)(
    "503 with the session state when nothing is cached (%s)",
    async (state) => {
      const { api, total } = await mk({ session: released(state) });
      for (const path of ["/api/overview", "/api/clients"]) {
        const res = await api(path);
        expect(res.status).toBe(503);
        const text = await res.text();
        expect(unavailableSchema.parse(JSON.parse(text)).session).toEqual({ state, retryAt: 5 });
        expect(text).not.toContain("MAC-");
      }
      expect(total()).toBe(0);
    },
  );

  it("a failing read is not retried inside the back-off, and 503s without a cache", async () => {
    let calls = 0;
    const port: RouterPort = {
      read: () => {
        calls++;
        return Promise.reject(new Error("boom"));
      },
      write: () => Promise.reject(new Error("no")),
    };
    const { api, advance } = await mk({ port });
    expect((await api("/api/clients")).status).toBe(503);
    const first = calls;
    expect((await api("/api/clients")).status).toBe(503);
    expect(calls).toBe(first);
    advance(limits.readFailureBackoffMs + 1);
    await api("/api/clients");
    expect(calls).toBeGreaterThan(first);
  });
});
