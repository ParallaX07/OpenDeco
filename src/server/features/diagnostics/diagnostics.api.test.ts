import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  clientDiagnosisSchema,
  diagnosticsBusySchema,
  diagnosticsResultSchema,
} from "../../../shared/schemas/diagnostics.ts";
import { createApp } from "../../app.ts";
import type { SessionControl } from "../../controlRoutes.ts";
import { makeTempDb } from "../../db/testDb.ts";
import { FIXTURES_DIR, loadFixtures } from "../../deco/fake/fixtures.ts";
import type { RouterPort } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { limits } from "../../limits.ts";
import { authed, csrf, login, panelEnv, stubGate, stubSession } from "../../testing/panel.ts";
import type { DiagnosticsProbe, PingStats } from "../connectivity/connectivity.ts";
import { createReads } from "../reads.ts";
import { createDiagnostics } from "./diagnostics.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec("DELETE FROM sessions;");
});

const fixtures = loadFixtures();
const ipv6Off = JSON.parse(
  readFileSync(join(FIXTURES_DIR, "variants/0x4006_IPV6_GET.off.json"), "utf8"),
);

const reply: PingStats = {
  status: "ok",
  sent: 5,
  received: 5,
  lossPct: 0,
  rttMinMs: 10,
  rttAvgMs: 10,
  rttMaxMs: 10,
  tooBig: false,
  mtu: null,
  noRoute: false,
};

// An injected probe: never touches the network. `hold` keeps a run in flight.
function fakeProbe() {
  const calls: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  const probe: DiagnosticsProbe = {
    ping: async () => "reply",
    resolve: async () => true,
    async pingStats(host, opts) {
      calls.push(`ping ${host}${opts?.dontFragment ? " df" : ""}`);
      if (held) await gate;
      return reply;
    },
    async tracepath(host) {
      calls.push(`tracepath ${host}`);
      return {
        status: "ok",
        hops: [{ ttl: 1, address: "192.168.68.1", rttMs: 1 }],
        reached: true,
        pmtu: 1480,
      };
    },
    async lookup(name, server) {
      calls.push(`lookup ${name} @${server}`);
      return { status: "ok", ms: 5, addresses: 1, code: null };
    },
    icmpMode: async () => "datagram",
  };
  return {
    probe,
    calls,
    hold: () => (held = true),
    release,
  };
}

function setup(opts: { session?: SessionControl } = {}) {
  let clock = 1_000_000_000_000;
  const reads: string[] = [];
  const linkOnly: string[] = [];
  const writes: string[] = [];
  const port: RouterPort = {
    async read(name, o) {
      reads.push(name);
      if (o?.existingLinkOnly) linkOnly.push(name);
      await Promise.resolve();
      if (name === "IPV6_GET") return structuredClone(ipv6Off);
      return structuredClone(fixtures.reads.get(getEntry(name)!.opcode));
    },
    write: async (name) => {
      writes.push(name);
      throw new Error("diagnostics never writes");
    },
  };
  const session = opts.session ?? stubSession();
  const fp = fakeProbe();
  const diagnostics = createDiagnostics({
    reads: createReads({ port, session, now: () => clock }),
    probe: fp.probe,
    hostNets: () => [{ name: "eth0", ip: "192.168.68.20", mask: "255.255.255.0" }],
    targets: {
      publicV4: ["1.1.1.1", "8.8.8.8"],
      publicV6: ["2606:4700:4700::1111"],
      dnsName: "example.com",
    },
    now: () => clock,
  });
  return {
    port,
    session,
    diagnostics,
    fp,
    reads,
    linkOnly,
    writes,
    advance: (ms: number) => void (clock += ms),
    now: () => clock,
  };
}

async function mk(opts: { session?: SessionControl } = {}) {
  const s = setup(opts);
  const app = createApp(await panelEnv(), {
    db: t.db,
    port: s.port,
    session: s.session,
    gate: stubGate(t.db),
    diagnostics: s.diagnostics,
    now: s.now,
  });
  return { ...s, app, api: authed(app, await login(app)) };
}

describe("POST /api/diagnostics/run", () => {
  it("needs a panel session", async () => {
    const { app } = await mk();
    expect(
      (await app.request("/api/diagnostics/run", { method: "POST", headers: csrf })).status,
    ).toBe(401);
    expect((await app.request("/api/clients/MAC-00000012/diagnosis")).status).toBe(401);
  });

  it("returns the evidence and a verdict, reading only and probing through the injected probe", async () => {
    const { api, fp, reads, writes } = await mk();
    const res = await api("/api/diagnostics/run", { method: "POST" });
    expect(res.status).toBe(200);
    const r = diagnosticsResultSchema.parse(await res.json());
    expect(r.icmp).toBe("datagram");
    expect(r.verdict).toMatchObject({ outcome: "healthy", layer: null });
    expect(r.checks.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        "host_link",
        "deco_ping",
        "wan_port",
        "wan_session",
        "beyond",
        "dns",
        "path_mtu",
      ]),
    );
    // Panel-host checks: the Deco's LAN IP, the PPPoE peer, public targets, a big DF ping, DNS at three servers.
    expect(fp.calls).toEqual(
      expect.arrayContaining([
        "ping 192.168.68.1",
        "ping 203.0.113.3",
        "ping 1.1.1.1",
        "ping 1.1.1.1 df",
        "tracepath 1.1.1.1",
        "lookup example.com @192.168.68.1",
        "lookup example.com @1.1.1.1",
        "lookup example.com @203.0.113.2",
      ]),
    );
    // Router evidence comes from existing reads, each once, and nothing is written.
    expect(new Set(reads)).toEqual(
      new Set([
        "INTERNET_GET",
        "IPV4_GET",
        "IPV6_GET",
        "DEVICE_LIST_GET",
        "DEVICE_SIGNAL_LEVEL_LIST_GET",
        "FIXED_WAN_PORT_GET",
      ]),
    );
    expect(reads).toHaveLength(6);
    expect(writes).toEqual([]);
  });

  // A link that drops mid-run must not be logged in to again by the reads that follow.
  it("lets only the first router read of a run log in", async () => {
    const { api, reads, linkOnly } = await mk();
    await api("/api/diagnostics/run", { method: "POST" });
    expect(reads[0]).toBe("INTERNET_GET");
    expect(linkOnly).toEqual(reads.slice(1));
    expect(linkOnly).toHaveLength(5);
    expect(limits.diagMinRunGapMs).toBeGreaterThanOrEqual(limits.fastPollMs);
  });

  it("serializes: a second call while one runs joins it instead of probing twice", async () => {
    const { api, fp } = await mk();
    fp.hold();
    const a = api("/api/diagnostics/run", { method: "POST" });
    const b = api("/api/diagnostics/run", { method: "POST" });
    await new Promise((r) => setTimeout(r, 20));
    fp.release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.status).toBe(200);
    expect(rb.status).toBe(200);
    expect(await rb.json()).toEqual(await ra.json());
    expect(fp.calls.filter((c) => c === "ping 1.1.1.1")).toHaveLength(1);
  });

  it("refuses a new run until the minimum gap has passed", async () => {
    const { api, advance, now } = await mk();
    const first = await api("/api/diagnostics/run", { method: "POST" });
    expect(first.status).toBe(200);
    const finished = diagnosticsResultSchema.parse(await first.json()).finishedAt;
    const busy = await api("/api/diagnostics/run", { method: "POST" });
    expect(busy.status).toBe(429);
    expect(diagnosticsBusySchema.parse(await busy.json()).retryAt).toBe(
      finished + limits.diagMinRunGapMs,
    );
    advance(limits.diagMinRunGapMs + 1);
    expect(now()).toBeGreaterThan(finished + limits.diagMinRunGapMs);
    expect((await api("/api/diagnostics/run", { method: "POST" })).status).toBe(200);
  });

  it("answers with a verdict (not an error) when the Deco cannot be read", async () => {
    const session = stubSession({
      status: () => ({ ...stubSession().status(), state: "login_locked", retryAt: 5 }),
    });
    const { api } = await mk({ session });
    const res = await api("/api/diagnostics/run", { method: "POST" });
    expect(res.status).toBe(200);
    const r = diagnosticsResultSchema.parse(await res.json());
    expect(r.routerReadAt).toBeNull();
    expect(r.verdict.layer).toBe("deco_lan");
    // The answers from this host still count: the internet is fine.
    expect(r.checks.find((c) => c.id === "beyond")?.status).toBe("pass");
  });
});

describe("GET /api/clients/:mac/diagnosis", () => {
  const weak = (fixtures.reads.get(0x4012) as any).client_list.find(
    (c: any) => c.linked_device_info?.signal_level?.band5 === 1,
  );

  it("gives a Wi-Fi verdict from the client's signal and its Deco", async () => {
    const { api } = await mk();
    const res = await api(`/api/clients/${weak.mac}/diagnosis`);
    expect(res.status).toBe(200);
    const d = clientDiagnosisSchema.parse(await res.json());
    expect(d).toMatchObject({ level: "weak", signalLevel: 1, signalDbm: -87, band: "5" });
    expect(d.nodeName).toBeTruthy();
  });

  it("404s an unknown client and 503s when the Deco has never been read", async () => {
    const { api } = await mk();
    expect((await api("/api/clients/MAC-99999999/diagnosis")).status).toBe(404);
    const locked = stubSession({
      status: () => ({ ...stubSession().status(), state: "login_locked", retryAt: 5 }),
    });
    const down = await mk({ session: locked });
    expect((await down.api(`/api/clients/${weak.mac}/diagnosis`)).status).toBe(503);
  });
});
