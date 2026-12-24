import { describe, expect, it } from "vite-plus/test";
import { canonicalV6, v6Net64 } from "../../../shared/ipv6Addr.ts";
import { checkFirewallRule, type FirewallGuardInput } from "./firewallGuard.ts";

const check = (rule: Partial<FirewallGuardInput["rule"]>, over: Partial<FirewallGuardInput> = {}) =>
  checkFirewallRule({
    rule: { ip: "2001:db8:1:2::10", port: 8080, protocol: "tcp", name: "web", ...rule },
    v6: {
      enable_ipv6: true,
      wan: { ip_info: { ip: "2001:db8:1:2::99/64" } },
      lan: { ip: "2001:db8:1:2::1/64", prefix: "2001:db8:1:2::" },
    },
    existing: [],
    hostV6: ["2001:db8:1:2::50", "fe80::1"],
    panelPort: 47780,
    ...over,
  })?.reason;

describe("addresses", () => {
  it("one spelling, and the first 64 bits", () => {
    expect(canonicalV6("2001:0DB8:0:0:0:0:0:0010")).toBe("2001:db8::10");
    expect(canonicalV6("192.0.2.1")).toBeNull();
    expect(v6Net64("2001:db8:1:2::")).toBe("2001:db8:1:2");
    expect(v6Net64("2001:db8::10")).toBe("2001:db8:0:0");
    expect(v6Net64("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(v6Net64("::1")).toBe("0:0:0:0");
  });
});

describe("checkFirewallRule", () => {
  it("lets a device on the Deco's network through", () => {
    expect(check({})).toBeUndefined();
    expect(check({ ip: "2001:DB8:1:2:0:0:0:10" })).toBeUndefined();
  });
  it("refuses anything off that network", () => {
    for (const ip of ["::", "::1", "fe80::10", "ff02::1", "2001:db8:1:3::10", "2606:4700::1"]) {
      expect(check({ ip }), ip).toBe("outside_lan");
    }
  });
  it("refuses the Deco's own addresses, in any spelling", () => {
    for (const ip of ["2001:db8:1:2::", "2001:db8:1:2::1", "2001:DB8:1:2:0::1", "2001:db8:1:2::99"])
      expect(check({ ip }), ip).toBe("deco_address");
  });
  it("refuses the Deco's address when it reports a link-local one, and ::1", () => {
    const v6 = { enable_ipv6: true, lan: { ip: "fe80::a:b:c:d/64", prefix: "2001:db8:1:2::" } };
    expect(check({ ip: "2001:db8:1:2:a:b:c:d" }, { v6 })).toBe("deco_address");
    expect(check({ ip: "2001:db8:1:2::1" }, { v6 })).toBe("deco_address");
    expect(check({}, { v6 })).toBeUndefined();
  });
  it("refuses the panel's port on this computer only", () => {
    expect(check({ ip: "2001:db8:1:2::50", port: 47780 })).toBe("panel_port");
    expect(check({ ip: "2001:db8:1:2::50" })).toBeUndefined();
    expect(check({ port: 47780 })).toBeUndefined();
  });
  it("refuses a port already open on that device; All covers TCP, the port may be text", () => {
    const e = { ip: "2001:db8:1:2:0::10", port: "8080", protocol: "all" };
    expect(check({}, { existing: [e] })).toBe("duplicate");
    expect(check({}, { existing: [{ ...e, protocol: "udp" }] })).toBeUndefined();
    expect(check({}, { existing: [{ ...e, port: "81" }] })).toBeUndefined();
  });
  it("refuses when the prefix cannot be read", () => {
    expect(check({}, { v6: { enable_ipv6: true, lan: { prefix: "64" } } })).toBe("no_prefix");
  });
});
