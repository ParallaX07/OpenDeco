import { describe, expect, it } from "vite-plus/test";
import { parsePorts, pfFieldsSchema } from "../../../shared/schemas/portForwarding.ts";
import { routeFieldsSchema } from "../../../shared/schemas/staticRoutes.ts";
import { checkPortForward, checkStaticRoute, type PfGuardInput } from "./guards.ts";

const LAN = { ip: "192.168.68.1", mask: "255.255.255.0" };
const base = {
  name: "web",
  protocol: "tcp" as "tcp" | "udp" | "all",
  externalPort: "8080",
  internalIp: "192.168.68.120",
  internalPort: "80",
};
const pf = (
  over: Partial<Omit<PfGuardInput, "fields">> & { fields?: Partial<typeof base> } = {},
): PfGuardInput => ({
  lan: LAN,
  decoIps: new Set(["192.168.68.1", "192.168.68.250"]),
  hostIps: new Set(["192.168.68.50"]),
  panelPort: 47780,
  existing: [],
  addTo: { count: 0, max: 64 },
  ...over,
  fields: { ...base, ...over.fields },
});
const reason = (i: PfGuardInput) => checkPortForward(i)?.reason ?? null;

describe("Port Forwarding guards", () => {
  it("allows an ordinary rule", () => {
    expect(checkPortForward(pf())).toBeNull();
  });

  it("never forwards to a Deco node or the LAN IP, so never its management ports", () => {
    expect(
      reason(
        pf({ fields: { internalIp: "192.168.68.250", internalPort: "443", externalPort: "443" } }),
      ),
    ).toBe("deco_node");
    expect(
      reason(
        pf({ fields: { internalIp: "192.168.68.1", internalPort: "22", externalPort: "22" } }),
      ),
    ).toBe("deco_node");
  });

  it("never exposes the panel's own port on the panel host, alone or inside a range", () => {
    const host = { internalIp: "192.168.68.50" };
    expect(reason(pf({ fields: { ...host, externalPort: "47780", internalPort: "" } }))).toBe(
      "panel_port",
    );
    expect(
      reason(pf({ fields: { ...host, externalPort: "47000-48000", internalPort: "47000-48000" } })),
    ).toBe("panel_port");
    // another port on the host, or the panel's port on another device, is fine
    expect(
      reason(pf({ fields: { ...host, externalPort: "8080", internalPort: "8080" } })),
    ).toBeNull();
    expect(reason(pf({ fields: { externalPort: "47780", internalPort: "47780" } }))).toBeNull();
  });

  it("refuses the DHCP and DHCPv6 client ports as external ports, for every protocol", () => {
    for (const p of ["67", "68", "546", "547", "60-70", "500-600"]) {
      for (const protocol of ["tcp", "udp", "all"] as const) {
        expect(reason(pf({ fields: { externalPort: p, internalPort: "", protocol } })), p).toBe(
          "dhcp_port",
        );
      }
    }
    expect(reason(pf({ fields: { externalPort: "69", internalPort: "" } }))).toBeNull();
  });

  it("refuses an external range that covers the Deco's control ports", () => {
    expect(reason(pf({ fields: { externalPort: "20001", internalPort: "" } }))).toBe("deco_port");
    expect(reason(pf({ fields: { externalPort: "19990-20010", internalPort: "" } }))).toBe(
      "deco_port",
    );
  });

  it("refuses an address outside the subnet, the network, the broadcast and a bad address", () => {
    expect(reason(pf({ fields: { internalIp: "10.0.0.5" } }))).toBe("outside_lan");
    expect(reason(pf({ fields: { internalIp: "192.168.68.0" } }))).toBe("bad_ip");
    expect(reason(pf({ fields: { internalIp: "192.168.68.255" } }))).toBe("bad_ip");
    expect(reason(pf({ fields: { internalIp: "nope" } }))).toBe("bad_ip");
  });

  it("refuses when the LAN is unknown", () => {
    expect(reason(pf({ lan: null }))).toBe("no_lan");
  });

  it("refuses a clash on the external port by protocol, but not with itself", () => {
    const existing = [{ id: "1", protocol: "tcp", external: parsePorts("8000-8100") }];
    expect(reason(pf({ existing }))).toBe("port_used");
    expect(reason(pf({ existing, fields: { protocol: "udp" } }))).toBeNull();
    expect(reason(pf({ existing, fields: { protocol: "all" } }))).toBe("port_used");
    expect(reason(pf({ existing, selfId: "1" }))).toBeNull();
  });

  it("refuses an add to a full list", () => {
    expect(reason(pf({ addTo: { count: 64, max: 64 } }))).toBe("list_full");
    expect(reason(pf({ addTo: { count: 63, max: 64 } }))).toBeNull();
  });
});

describe("Port Forwarding schema", () => {
  const parse = (over: Partial<typeof base>) => pfFieldsSchema.safeParse({ ...base, ...over });
  it("takes ports 1-65535 and ranges A-B with A <= B", () => {
    expect(parse({}).success).toBe(true);
    for (const p of ["0", "65536", "abc", "08", "9-3", "1-70000", "1-", "-5", ""]) {
      expect(parse({ externalPort: p, internalPort: "" }).success, p).toBe(false);
    }
    expect(parsePorts("5-5")).toEqual({ from: 5, to: 5 });
  });

  it("needs equal range sizes, and a blank internal port means the same", () => {
    expect(parse({ externalPort: "100-110", internalPort: "200-210" }).success).toBe(true);
    expect(parse({ externalPort: "100-110", internalPort: "200-205" }).success).toBe(false);
    expect(parse({ externalPort: "100-110", internalPort: "200" }).success).toBe(false);
    expect(parse({ externalPort: "100-110", internalPort: "" }).success).toBe(true);
  });

  it("limits the name to 32 characters and the address to IPv4", () => {
    expect(parse({ name: "x".repeat(33) }).success).toBe(false);
    expect(parse({ name: "  " }).success).toBe(false);
    expect(parse({ internalIp: "192.168.68.999" }).success).toBe(false);
  });
});

const route = { name: "r1", ip: "198.51.100.0", mask: "255.255.255.0", gateway: "192.168.68.3" };
const SYSTEM = [
  { ip: "0.0.0.0", mask: "0.0.0.0" },
  { ip: "203.0.113.3", mask: "255.255.255.255" },
  { ip: "192.168.68.0", mask: "255.255.255.0" },
];
const WAN = ["203.0.113.4", "203.0.113.3", "203.0.113.2", "203.0.113.1"];
const rg = (
  fields: Partial<typeof route>,
  over: Partial<Parameters<typeof checkStaticRoute>[0]> = {},
) =>
  checkStaticRoute({
    fields: { ...route, ...fields },
    confirm: "routes",
    lan: LAN,
    system: SYSTEM,
    wanAddrs: WAN,
    decoIps: new Set(["192.168.68.1", "192.168.68.2"]),
    hostIps: new Set(["192.168.68.50"]),
    existing: [],
    addTo: { count: 0, max: 32 },
    ...over,
  })?.reason ?? null;

describe("Static Routing guards", () => {
  it("allows a route to an unused network via a LAN device", () => {
    expect(rg({})).toBeNull();
  });

  it("needs the typed word only for a destination with public addresses", () => {
    const ask = (ip: string, mask: string, confirm?: string) => rg({ ip, mask }, { confirm });
    expect(ask("198.51.100.0", "255.255.255.0")).toBe("unconfirmed");
    expect(ask("8.0.0.0", "255.0.0.0", "route")).toBe("unconfirmed");
    expect(ask("8.0.0.0", "255.0.0.0", "routes")).toBeNull();
    expect(ask("10.0.0.0", "255.0.0.0")).toBeNull();
    expect(ask("172.16.0.0", "255.240.0.0")).toBeNull();
    expect(ask("192.168.1.0", "255.255.255.0")).toBeNull();
    expect(ask("100.64.0.0", "255.255.0.0")).toBeNull();
    expect(ask("169.254.0.0", "255.255.0.0")).toBeNull();
    // wider than, or next to, a private block
    expect(ask("172.0.0.0", "255.0.0.0")).toBe("unconfirmed");
    expect(ask("172.32.0.0", "255.255.0.0")).toBe("unconfirmed");
    expect(ask("100.128.0.0", "255.255.0.0")).toBe("unconfirmed");
  });

  it("refuses a destination that is not the network address, the default route and bad networks", () => {
    expect(rg({ ip: "198.51.100.5" })).toBe("not_network");
    expect(rg({ ip: "0.0.0.0", mask: "0.0.0.0" })).toBe("default_route");
    expect(rg({ ip: "127.0.0.0", mask: "255.0.0.0" })).toBe("bad_ip");
    expect(rg({ ip: "224.0.0.0", mask: "255.0.0.0" })).toBe("bad_ip");
    expect(rg({ ip: "0.0.0.0", mask: "255.0.0.0" })).toBe("bad_ip");
  });

  it("refuses a route that overlaps the LAN subnet, in either direction, or the Deco's own routes", () => {
    expect(rg({ ip: "192.168.68.0", mask: "255.255.255.0" })).toBe("overlaps_lan");
    expect(rg({ ip: "192.168.68.128", mask: "255.255.255.128" })).toBe("overlaps_lan");
    expect(rg({ ip: "192.168.0.0", mask: "255.255.0.0" })).toBe("overlaps_lan");
    expect(rg({ ip: "192.0.0.0", mask: "255.0.0.0" })).toBe("overlaps_lan");
    expect(
      rg(
        { ip: "100.64.0.0", mask: "255.255.0.0" },
        { system: [{ ip: "100.64.0.0", mask: "255.192.0.0" }] },
      ),
    ).toBe("overlaps_system");
  });

  it("does not count the Deco's mirror of a static route as its own route (an edit keeps working)", () => {
    const mirrored = { system: [...SYSTEM, { ip: route.ip, mask: route.mask }] };
    const self = { id: "1797840576-38", name: "r1", ip: route.ip, mask: route.mask };
    expect(rg({ name: "r2" }, { ...mirrored, existing: [self], selfId: self.id })).toBeNull();
    // an add of the same network is still a duplicate
    expect(rg({ name: "r2" }, { ...mirrored, existing: [self] })).toBe("duplicate");
    // a mirror with no matching static route stays the Deco's own
    expect(rg({}, mirrored)).toBe("overlaps_system");
  });

  it("refuses routes broader than /8 and any that cover the WAN address, gateway or DNS", () => {
    expect(rg({ ip: "128.0.0.0", mask: "128.0.0.0" })).toBe("too_broad");
    expect(rg({ ip: "198.0.0.0", mask: "254.0.0.0" })).toBe("too_broad");
    expect(rg({ ip: "203.0.113.0", mask: "255.255.255.0" })).toBe("covers_wan");
    expect(rg({ ip: "203.0.113.2", mask: "255.255.255.255" })).toBe("covers_wan");
    expect(rg({ ip: "203.0.0.0", mask: "255.0.0.0" })).toBe("covers_wan");
    expect(rg({}, { wanAddrs: ["198.51.100.9"] })).toBe("covers_wan");
  });

  it("fails closed when the WAN addresses or the system routes are unknown", () => {
    expect(rg({}, { wanAddrs: null })).toBe("wan_unknown");
    expect(rg({}, { wanAddrs: [] })).toBe("wan_unknown");
    expect(rg({}, { system: null })).toBe("system_unknown");
  });

  it("refuses a Deco node or the panel host as the gateway", () => {
    expect(rg({ gateway: "192.168.68.2" })).toBe("gateway_is_deco");
    expect(rg({ gateway: "192.168.68.50" })).toBe("gateway_is_panel_host");
  });

  it("needs a gateway on the LAN that is not the Deco, the network or the broadcast", () => {
    expect(rg({ gateway: "10.1.1.1" })).toBe("gateway_outside_lan");
    expect(rg({ gateway: "192.168.68.0" })).toBe("gateway_outside_lan");
    expect(rg({ gateway: "192.168.68.255" })).toBe("gateway_outside_lan");
    expect(rg({ gateway: "192.168.68.1" })).toBe("gateway_is_deco");
    expect(rg({ gateway: "0.0.0.0" })).toBe("gateway_outside_lan");
  });

  it("refuses duplicates and a full list, but not the route itself", () => {
    const existing = [{ id: "1", name: "r1", ip: "198.51.100.0", mask: "255.255.255.0" }];
    expect(rg({}, { existing })).toBe("duplicate");
    expect(rg({}, { existing, selfId: "1" })).toBeNull();
    expect(rg({ ip: "198.51.101.0" }, { existing })).toBe("duplicate_name");
    expect(rg({}, { addTo: { count: 32, max: 32 } })).toBe("list_full");
  });

  it("the schema refuses a non-contiguous or zero mask and a host address as the destination", () => {
    const parse = (o: Partial<typeof route>) => routeFieldsSchema.safeParse({ ...route, ...o });
    expect(parse({}).success).toBe(true);
    expect(parse({ mask: "255.0.255.0" }).success).toBe(false);
    expect(parse({ mask: "0.0.0.0" }).success).toBe(false);
    expect(parse({ ip: "198.51.100.7" }).success).toBe(false);
  });
});
