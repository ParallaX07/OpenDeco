import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import { ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";
import {
  deviceSignalLevelListResultSchema,
  internetResultSchema,
  ipv4ResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { wanPortReadSchema } from "../../../shared/schemas/wanPort.ts";
import { FIXTURES_DIR, loadFixtures } from "../../deco/fake/fixtures.ts";
import type { DnsLookup, PingStats } from "../connectivity/connectivity.ts";
import { diagnoseClient } from "./clientDiagnosis.ts";
import { decide } from "./decisionTable.ts";
import { buildChecks, type HostFacts, type Inputs, type RouterFacts } from "./evidence.ts";

// Scenarios are the redacted M4 fixtures (healthy) and variants/ files (failures).
const fx = loadFixtures();
const base = (op: number): any => structuredClone(fx.reads.get(op));
const variant = (file: string): any =>
  JSON.parse(readFileSync(join(FIXTURES_DIR, "variants", file), "utf8"));

const reply = (avg = 12, over: Partial<Extract<PingStats, { status: "ok" }>> = {}): PingStats => ({
  status: "ok",
  sent: 5,
  received: 5,
  lossPct: 0,
  rttMinMs: avg,
  rttAvgMs: avg,
  rttMaxMs: avg,
  tooBig: false,
  mtu: null,
  noRoute: false,
  ...over,
});
const silent = (over: Partial<Extract<PingStats, { status: "ok" }>> = {}): PingStats =>
  reply(0, { received: 0, lossPct: 100, rttMinMs: null, rttAvgMs: null, rttMaxMs: null, ...over });
const unavailable: PingStats = { status: "unavailable" };
const dns = (ok: boolean): DnsLookup =>
  ok
    ? { status: "ok", ms: 20, addresses: 1, code: null }
    : { status: "fail", ms: null, addresses: 0, code: "ETIMEOUT" };

type Over = { router?: Partial<RouterFacts>; host?: Partial<HostFacts> };

function inputs(over: Over = {}): Inputs {
  const router: RouterFacts = {
    internet: internetResultSchema.parse(base(0x400c)),
    ipv4: ipv4ResultSchema.parse(base(0x4004)),
    // IPv6 is off in the user's real setup; the base fixture (on, offline) is its own scenario.
    ipv6: ipv6ReadSchema.parse(variant("0x4006_IPV6_GET.off.json")),
    devices: deviceListResultSchema.parse(base(0x400f)),
    signals: deviceSignalLevelListResultSchema.parse(base(0x4094)),
    wanPort: wanPortReadSchema.parse(base(0x4242)),
    link: "fresh",
    ...over.router,
  };
  const host: HostFacts = {
    nets: [{ name: "eth0", ip: "192.168.68.20", mask: "255.255.255.0" }],
    decoIp: "192.168.68.1",
    decoPing: { target: "192.168.68.1", stats: reply(1) },
    // The PPPoE peer: many do not answer a ping.
    gatewayPing: { target: "203.0.113.3", stats: silent() },
    publicV4: [
      { target: "1.1.1.1", stats: reply(10) },
      { target: "8.8.8.8", stats: reply(11) },
    ],
    publicV6: [{ target: "2606:4700:4700::1111", stats: reply(14) }],
    trace: {
      target: "1.1.1.1",
      result: {
        status: "ok",
        hops: [
          { ttl: 1, address: "192.168.68.1", rttMs: 0.5 },
          { ttl: 2, address: "203.0.113.3", rttMs: 3 },
        ],
        reached: true,
        pmtu: 1480,
      },
    },
    pmtu: { target: "1.1.1.1", payload: 1452, stats: reply(10) },
    dns: {
      name: "example.com",
      deco: dns(true),
      direct: { server: "1.1.1.1", result: dns(true) },
      isp: { server: "203.0.113.2", result: dns(true) },
    },
    ...over.host,
  };
  return { router, host };
}

const verdictOf = (over: Over = {}) => decide(buildChecks(inputs(over)));
const checkOf = (over: Over, id: string) => buildChecks(inputs(over)).find((c) => c.id === id)!;
const allDead = {
  publicV4: [
    { target: "1.1.1.1", stats: silent() },
    { target: "8.8.8.8", stats: silent() },
  ],
};

describe("decision table scenarios", () => {
  it("all healthy: no layer is blamed", () => {
    const v = verdictOf();
    expect(v).toMatchObject({ outcome: "healthy", layer: null });
    expect(v.advice).toEqual([]);
  });

  it("a silent PPPoE peer is evidence only, never a failure", () => {
    expect(checkOf({}, "isp_gateway").status).toBe("unknown");
  });

  it("WAN cable down: cable or ONU power, with the app's title", () => {
    const v = verdictOf({
      router: {
        internet: internetResultSchema.parse(variant("0x400c_INTERNET_GET.unplugged.json")),
      },
      host: allDead,
    });
    expect(v).toMatchObject({ outcome: "problem", layer: "wan_port", title: "Cable Unplugged" });
    expect(v.evidenceRefs).toEqual(["wan_port"]);
    expect(v.advice.join(" ")).toMatch(/ONU is powered/);
  });

  it("the master's own 'unplugged' cause also marks the WAN port", () => {
    const devices = deviceListResultSchema.parse(base(0x400f));
    devices.device_list[0]!.inet_error_msg = "unplugged";
    expect(verdictOf({ router: { devices } }).layer).toBe("wan_port");
  });

  it("no reply from the PPPoE server: cable, ONU or ISP, the most checkable first", () => {
    const internet = internetResultSchema.parse(variant("0x400c_INTERNET_GET.pppoe_down.json"));
    const v = verdictOf({ router: { internet }, host: allDead });
    expect(v).toMatchObject({
      outcome: "problem",
      layer: "pppoe",
      title: "The Deco gets no reply from your ISP",
    });
    expect(v.explanation).toMatch(/cable between the ONU.*ONU or its fibre.*ISP/);
    expect(v.advice[0]).toMatch(/cable between the ONU/);
    expect(v.advice.join(" ")).toMatch(/LOS/);
  });

  it("PPPoE refused with bad credentials says so and warns against retry loops", () => {
    const internet = internetResultSchema.parse(variant("0x400c_INTERNET_GET.pppoe_down.json"));
    internet.ipv4!.error_code = -2101;
    const v = verdictOf({ router: { internet } });
    expect(v.title).toBe("Invalid Username or Password");
    expect(v.advice.join(" ")).toMatch(/lock/);
  });

  it("a PPPoE session that is still connecting is not a verdict", () => {
    const internet = internetResultSchema.parse(base(0x400c));
    internet.ipv4!.dial_status = "connecting";
    expect(checkOf({ router: { internet } }, "wan_session").status).toBe("unknown");
  });

  it("a PPPoE session stuck connecting with no address and dead public targets is a PPPoE verdict", () => {
    const internet = internetResultSchema.parse(base(0x400c));
    internet.ipv4!.dial_status = "connecting";
    internet.ipv4!.ip_info = { ...internet.ipv4!.ip_info, ip: "" };
    const v = verdictOf({ router: { internet }, host: { ...allDead, pmtu: null } });
    expect(v).toMatchObject({ outcome: "problem", layer: "pppoe", title: "No internet session" });
    expect(v.explanation).toMatch(/ONU \/ fibre/);
    // Still unknown while the public targets answer.
    expect(checkOf({ router: { internet } }, "wan_session").status).toBe("unknown");
  });

  it("the main Deco's session cause fails the session even when INTERNET_GET was read", () => {
    const devices = deviceListResultSchema.parse(base(0x400f));
    devices.device_list[0]!.inet_error_msg = "without_ip_pppoe";
    const c = checkOf({ router: { devices }, host: { ...allDead, pmtu: null } }, "wan_session");
    expect(c).toMatchObject({ status: "fail", layer: "pppoe" });
    expect(c.evidence).toMatch(/without_ip_pppoe/);
    // A lagging cause on a connected session with a working internet is not a failure.
    expect(checkOf({ router: { devices } }, "wan_session").status).toBe("pass");
  });

  it("no internet beyond the Deco does not claim a fine session when the WAN state was not read", () => {
    const readFine = verdictOf({ host: { ...allDead, pmtu: null } });
    expect(readFine.explanation).toMatch(/session looks fine/);
    const v = verdictOf({
      router: { internet: null, link: "down" },
      // No gateway is known while the Deco's WAN state is unread.
      host: { ...allDead, gatewayPing: null, pmtu: null },
    });
    expect(v).toMatchObject({ layer: "beyond", title: "No internet beyond the Deco" });
    expect(v.explanation).not.toMatch(/looks fine/);
    expect(v.explanation).toMatch(/could not be read/);
    expect(v.evidenceRefs).toEqual(expect.arrayContaining(["router_reads", "wan_session"]));
  });

  it("the Deco says up but offline, the gateway answers, public targets dead: the fault is beyond", () => {
    const internet = internetResultSchema.parse(base(0x400c));
    internet.ipv4!.inet_status = "offline";
    const over = {
      router: { internet },
      host: { ...allDead, gatewayPing: { target: "10.0.0.1", stats: reply(3) }, pmtu: null },
    };
    expect(checkOf(over, "isp_gateway").status).toBe("pass");
    expect(checkOf(over, "beyond").status).toBe("fail");
    expect(verdictOf(over)).toMatchObject({ layer: "beyond", title: "ISP upstream problem" });
  });

  it("gateway answers but nothing beyond: ISP upstream", () => {
    const v = verdictOf({
      host: { ...allDead, gatewayPing: { target: "10.0.0.1", stats: reply(3) }, pmtu: null },
    });
    expect(v).toMatchObject({ outcome: "problem", layer: "beyond", title: "ISP upstream problem" });
    expect(v.evidenceRefs).toContain("isp_gateway");
  });

  it("nothing beyond and a silent peer: no internet beyond the Deco (not the gateway's fault)", () => {
    const v = verdictOf({ host: { ...allDead, pmtu: null } });
    expect(v).toMatchObject({ layer: "beyond", title: "No internet beyond the Deco" });
  });

  it("the Deco says the session is up but offline, and nothing answers: ISP gateway layer", () => {
    const internet = internetResultSchema.parse(base(0x400c));
    internet.ipv4!.inet_status = "offline";
    const v = verdictOf({ router: { internet }, host: { ...allDead, pmtu: null } });
    expect(v).toMatchObject({
      layer: "isp_gateway",
      title: "The ISP session is up but the internet is down",
    });
  });

  it("DNS broken: addresses answer but the Deco's resolver does not", () => {
    const base_ = inputs().host.dns;
    const v = verdictOf({ host: { dns: { ...base_, deco: dns(false) } } });
    expect(v).toMatchObject({ outcome: "problem", layer: "dns" });
    expect(v.title).toBe("DNS isn't working through the Deco");
    expect(v.explanation).toMatch(/ISP DNS: ok/);
  });

  it("DNS dead everywhere while pings work", () => {
    const d = inputs().host.dns;
    const v = verdictOf({
      host: { dns: { ...d, deco: dns(false), direct: { server: "1.1.1.1", result: dns(false) } } },
    });
    expect(v).toMatchObject({ layer: "dns", title: "DNS isn't answering" });
  });

  it("IPv6 only broken: IPv4 is fine, IPv6 is on and offline", () => {
    // The base IPV6_GET fixture has IPv6 on; its INTERNET_GET says IPv6 offline.
    const v = verdictOf({
      router: { ipv6: ipv6ReadSchema.parse(base(0x4006)) },
      host: { publicV6: [{ target: "2606:4700:4700::1111", stats: silent() }] },
    });
    expect(v).toMatchObject({ outcome: "problem", layer: "ipv6", title: "IPv6 isn't working" });
  });

  it("IPv6 is not judged while it is off, even if v6 pings fail", () => {
    const v = verdictOf({ host: { publicV6: [{ target: "x", stats: silent() }] } });
    expect(v.outcome).toBe("healthy");
    expect(checkOf({}, "ipv6").status).toBe("unknown");
  });

  it("a host with no IPv6 route does not blame the IPv6 line", () => {
    const internet = internetResultSchema.parse(base(0x400c));
    internet.ipv6!.inet_status = "online";
    const v = verdictOf({
      router: { internet, ipv6: ipv6ReadSchema.parse(base(0x4006)) },
      host: { publicV6: [{ target: "x", stats: silent({ noRoute: true }) }] },
    });
    expect(v.outcome).toBe("healthy");
  });

  it("weak backhaul from the node list: Deco placement", () => {
    const v = verdictOf({
      router: {
        devices: deviceListResultSchema.parse(variant("0x400f_DEVICE_LIST_GET.weak_backhaul.json")),
        signals: deviceSignalLevelListResultSchema.parse(
          variant("0x4094_DEVICE_SIGNAL_LEVEL_LIST_GET.weak.json"),
        ),
      },
    });
    expect(v).toMatchObject({ outcome: "warning", layer: "mesh", title: "Unstable Connection" });
    expect(v.explanation).toMatch(/Master Bedroom/);
    expect(v.advice.join(" ")).toMatch(/closer|Ethernet/);
  });

  it("weak backhaul from the signal level alone, without the 'weak' cause", () => {
    const devices = deviceListResultSchema.parse(
      variant("0x400f_DEVICE_LIST_GET.weak_backhaul.json"),
    );
    devices.device_list[1]!.inet_error_msg = "well";
    const c = checkOf({ router: { devices } }, "node_2");
    expect(c).toMatchObject({ status: "warn" });
    expect(c.values.reason).toBe("weak_backhaul");
  });

  it("a satellite that dropped off the mesh fails the mesh layer", () => {
    const devices = deviceListResultSchema.parse(base(0x400f));
    devices.device_list[1]!.group_status = "disconnected";
    devices.device_list[1]!.inet_error_msg = "disconnected";
    const v = verdictOf({ router: { devices } });
    expect(v).toMatchObject({
      outcome: "problem",
      layer: "mesh",
      title: "We couldn't find the Deco",
    });
  });

  it("the Deco unreachable from the host: no ping and no control link", () => {
    const v = verdictOf({
      router: {
        internet: null,
        ipv4: null,
        ipv6: null,
        devices: null,
        signals: null,
        wanPort: null,
        link: "down",
      },
      host: { decoPing: { target: "192.168.68.1", stats: silent() }, ...allDead },
    });
    expect(v).toMatchObject({
      outcome: "problem",
      layer: "deco_lan",
      title: "The Deco can't be reached from this computer",
    });
  });

  it("the Deco answers a ping but cannot be read: a warning, not a failure", () => {
    const v = verdictOf({
      router: {
        internet: null,
        ipv4: null,
        ipv6: null,
        devices: null,
        signals: null,
        wanPort: null,
        link: "down",
      },
    });
    expect(v).toMatchObject({ outcome: "warning", layer: "deco_lan" });
    expect(v.title).toMatch(/can't be read/);
  });

  it("this computer has no network: the first layer, whatever else is wrong", () => {
    const v = verdictOf({ host: { nets: [], ...allDead } });
    expect(v).toMatchObject({ layer: "host_link", outcome: "problem" });
  });

  it("the first failing layer wins over a later one, and a failure over a warning", () => {
    const internet = internetResultSchema.parse(variant("0x400c_INTERNET_GET.unplugged.json"));
    const d = inputs().host.dns;
    const dnsBroken = { dns: { ...d, deco: dns(false) } };
    expect(verdictOf({ router: { internet }, host: { ...dnsBroken, ...allDead } }).layer).toBe(
      "wan_port",
    );
    const weak = deviceListResultSchema.parse(variant("0x400f_DEVICE_LIST_GET.weak_backhaul.json"));
    expect(verdictOf({ router: { devices: weak }, host: dnsBroken }).layer).toBe("dns");
  });

  it("a host that cannot ping judges the internet by the public DNS answer", () => {
    const host = {
      decoPing: { target: "192.168.68.1", stats: unavailable },
      gatewayPing: { target: "203.0.113.3", stats: unavailable },
      publicV4: [{ target: "1.1.1.1", stats: unavailable }],
      publicV6: [{ target: "x", stats: unavailable }],
      pmtu: null,
    };
    const ok = verdictOf({ host });
    expect(ok.outcome).toBe("healthy");
    expect(checkOf({ host }, "beyond").values.viaDns).toBe(true);
    const d = inputs().host.dns;
    const blind = verdictOf({
      host: {
        ...host,
        dns: { ...d, direct: { server: "1.1.1.1", result: { status: "unavailable" } } },
      },
    });
    expect(blind.outcome).toBe("inconclusive");
    expect(blind.evidenceRefs).toContain("beyond");
  });

  it("a big packet that is too big for the path warns about the MTU", () => {
    const v = verdictOf({
      host: {
        pmtu: { target: "1.1.1.1", payload: 1452, stats: silent({ tooBig: true, mtu: 1400 }) },
      },
    });
    expect(v).toMatchObject({
      outcome: "warning",
      layer: "path",
      title: "Path MTU is lower than expected",
    });
    expect(v.explanation).toMatch(/MTU 1400/);
  });

  it("a low WAN speed from the Deco warns", () => {
    const wanPort = wanPortReadSchema.parse(base(0x4242));
    wanPort.port_list![1]!.ethernet_physical_speed = 100;
    const v = verdictOf({ router: { wanPort } });
    expect(v).toMatchObject({
      outcome: "warning",
      layer: "path",
      title: "Abnormal WAN port speed",
    });
  });

  it("packet loss on the public targets is a warning", () => {
    const v = verdictOf({
      host: { publicV4: [{ target: "1.1.1.1", stats: reply(10, { received: 3, lossPct: 40 }) }] },
    });
    expect(v).toMatchObject({ outcome: "warning", layer: "beyond" });
  });
});

describe("per-client diagnosis", () => {
  const wifi = (level: number | null, band: "5" | "2.4" = "5") => ({
    online: true,
    band,
    signalLevel: level,
    signalDbm: level === 1 ? -87 : -39,
    nodeName: "Master Bedroom",
  });

  it("uses the app's levels: 3 Strong, 2 Medium, else Weak", () => {
    expect(diagnoseClient(wifi(3), null).level).toBe("strong");
    expect(diagnoseClient(wifi(2), null).level).toBe("medium");
    expect(diagnoseClient(wifi(1), null).level).toBe("weak");
    expect(diagnoseClient(wifi(0), null).level).toBe("unknown");
    expect(diagnoseClient(wifi(null), null).level).toBe("unknown");
  });

  it("a single weak client gets a Wi-Fi verdict with its dBm and node", () => {
    const d = diagnoseClient(wifi(1), {
      name: "Master Bedroom",
      backhaul: { type: "wired", level: null },
    });
    expect(d).toMatchObject({ level: "weak", title: "Weak signal" });
    expect(d.explanation).toMatch(/Master Bedroom/);
    expect(d.explanation).toMatch(/-87 dBm/);
    expect(d.advice.join(" ")).toMatch(/5 GHz/);
    expect(d.nodeBackhaul).toEqual({ type: "wired", level: null, weak: false });
  });

  it("a good signal behind a weak backhaul points at the Deco, not the client", () => {
    const d = diagnoseClient(wifi(3), {
      name: "Master Bedroom",
      backhaul: { type: "wireless", level: 1 },
    });
    expect(d.level).toBe("strong");
    expect(d.title).toBe("Strong signal, weak link behind it");
    expect(d.advice.join(" ")).toMatch(/Move Master Bedroom/);
  });

  it("wired and offline clients have no Wi-Fi verdict", () => {
    expect(diagnoseClient({ ...wifi(3), band: "wired" }, null).level).toBe("wired");
    expect(diagnoseClient({ ...wifi(3), online: false }, null).level).toBe("offline");
  });
});

describe("ONU evidence (optional)", () => {
  const onu = (over: Partial<NonNullable<Inputs["onu"]>> = {}) => ({
    ponState: "O5",
    rxDbm: -19.5,
    txDbm: 2.1,
    readAt: 1,
    ...over,
  });
  const withOnu = (o: NonNullable<Inputs["onu"]> | null | undefined, over: Over = {}) => {
    const i = inputs(over);
    return buildChecks({ ...i, onu: o });
  };

  it("adds no check and changes nothing when there is no reading", () => {
    const plain = buildChecks(inputs());
    expect(withOnu(undefined)).toEqual(plain);
    expect(withOnu(null)).toEqual(plain);
  });

  it("a healthy reading passes and leaves the verdict healthy", () => {
    const checks = withOnu(onu());
    expect(checks.find((c) => c.id === "onu")).toMatchObject({ status: "pass", layer: "pppoe" });
    expect(decide(checks).outcome).toBe("healthy");
  });

  it("a PON state other than O5 is blamed on the ONU / fibre, before the WAN session", () => {
    const sessionDown = variant("0x400c_INTERNET_GET.pppoe_down.json");
    const checks = withOnu(onu({ ponState: "O1", rxDbm: null }), {
      router: { internet: internetResultSchema.parse(sessionDown) },
    });
    const v = decide(checks);
    expect(v).toMatchObject({
      outcome: "problem",
      layer: "pppoe",
      title: "The ONU has no fibre link",
    });
    expect(v.evidenceRefs[0]).toBe("onu");
  });

  it("Rx power outside the receiver range fails; outside the optimal window only warns", () => {
    expect(decide(withOnu(onu({ rxDbm: -30 }))).outcome).toBe("problem");
    expect(decide(withOnu(onu({ rxDbm: -5 }))).outcome).toBe("problem");
    const warn = decide(withOnu(onu({ rxDbm: -26 })));
    expect(warn.outcome).toBe("warning");
    expect(warn.title).toBe("The fibre signal is marginal");
  });
});
