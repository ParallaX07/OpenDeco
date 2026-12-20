import { describe, expect, it } from "vite-plus/test";
import { staticWanProblem } from "../../shared/schemas/ipv4.ts";
import {
  checkIpv4State,
  classifyIpv4Params,
  IPV4_SHAPE_GRADES,
  ipv4SkipsPrecondition,
  weakIpv4Shapes,
  type Ipv4Shape,
} from "./ipv4Body.ts";
import { ipv6ApkProblem, weakIpv6Shapes } from "./ipv6Body.ts";

const wan = (w: object) => ({ wan: w });
const dyn = {
  dial_type: "dynamic_ip",
  support_mtu_size: true,
  enable_auto_dns: true,
  mtu_size: 1500,
};
const stat = {
  dial_type: "static_ip",
  mtu_size: 1500,
  ip_info: { ip: "198.51.100.20", mask: "255.255.255.0", gateway: "198.51.100.1", dns1: "9.9.9.9" },
};

describe("classifyIpv4Params: whole templates only", () => {
  it("accepts the ping body and the per-type bodies", () => {
    expect(classifyIpv4Params(wan({ enable_ping: true }))).toEqual({
      kind: "ok",
      shapes: ["ping"],
    });
    expect(classifyIpv4Params(wan(dyn))).toMatchObject({
      kind: "ok",
      shapes: ["type-dynamic", "mtu"],
    });
    expect(classifyIpv4Params(wan({ ...dyn, dial_type: "pppoe", mtu_size: 1480 }))).toMatchObject({
      kind: "ok",
    });
    expect(
      classifyIpv4Params(
        wan({ ...dyn, enable_auto_dns: false, ip_info: { dns1: "1.1.1.1", dns2: "" } }),
      ),
    ).toMatchObject({ kind: "ok" });
    expect(classifyIpv4Params(wan(stat))).toMatchObject({ kind: "ok" });
  });

  it("matches wan.md 1.5 exactly: no user_info, no service_info, no enable_auto_dns for static", () => {
    const pppoe = {
      dial_type: "pppoe",
      support_mtu_size: true,
      enable_auto_dns: true,
      mtu_size: 1480,
    };
    expect(classifyIpv4Params(wan(pppoe))).toMatchObject({ kind: "ok" });
    for (const extra of [
      { user_info: { username: "x", auto_config: false } },
      { service_info: { enable: false } },
    ]) {
      expect(classifyIpv4Params(wan({ ...pppoe, ...extra })).kind).toBe("refused");
    }
    expect(classifyIpv4Params(wan({ ...stat, enable_auto_dns: true })).kind).toBe("refused");
    // mtu is an integer, never text
    expect(classifyIpv4Params(wan({ ...dyn, mtu_size: "1500" })).kind).toBe("refused");
  });

  it("refuses bodies that yield no recognised template as unknown", () => {
    for (const w of [
      { support_mtu_size: false },
      { ip_info: {} },
      { mtu_size: 1400 },
      { enable_auto_dns: true },
      { ...dyn, user_info: { username: "x" } },
      { ...dyn, enable_auto_dns: true, ip_info: { dns1: "1.1.1.1" } },
      { ...stat, enable_auto_dns: false },
      { ...dyn, enable_ping: true },
      { ...dyn, lan: {} },
      { dial_type: "pppoe", enable_auto_dns: true },
    ]) {
      expect(classifyIpv4Params(wan(w)), JSON.stringify(w)).toMatchObject({ kind: "refused" });
    }
    expect(classifyIpv4Params({ wan: dyn, lan: {} })).toMatchObject({ kind: "refused" });
    expect(classifyIpv4Params(wan({ ...dyn, dial_type: "l2tp" }))).toMatchObject({
      kind: "refused",
    });
    expect(classifyIpv4Params(wan({ ...dyn, mtu_size: 1500, dial_type: "pppoe" }))).toMatchObject({
      kind: "refused",
    });
  });
});

describe("static WAN address rules", () => {
  const ok = ["198.51.100.20", "255.255.255.0", "198.51.100.1"] as const;
  it("accepts a good address", () => expect(staticWanProblem(...ok)).toBeNull());
  it("refuses the bad ones", () => {
    const lan = { ip: "192.168.68.1", mask: "255.255.255.0" };
    expect(staticWanProblem("198.51.100.20", "255.255.255.0", "198.51.100.20")).toMatch(
      /same as the IP/,
    );
    expect(staticWanProblem("198.51.100.0", "255.255.255.0", "198.51.100.1")).toMatch(
      /network or broadcast/,
    );
    expect(staticWanProblem("198.51.100.255", "255.255.255.0", "198.51.100.1")).toMatch(
      /network or broadcast/,
    );
    expect(staticWanProblem("198.51.100.20", "255.255.255.0", "198.51.101.1")).toMatch(
      /not in the same subnet/,
    );
    expect(staticWanProblem("198.51.100.20", "255.255.255.255", "198.51.100.20")).toMatch(
      /\/1 and \/30/,
    );
    expect(staticWanProblem("198.51.100.20", "255.255.255.254", "198.51.100.21")).toMatch(
      /\/1 and \/30/,
    );
    expect(staticWanProblem("198.51.100.20", "0.0.0.0", "198.51.100.21")).toMatch(
      /valid mask|\/1 and \/30/,
    );
    expect(staticWanProblem("198.51.100.20", "255.0.255.0", "198.51.100.1")).toMatch(/valid mask/);
    expect(staticWanProblem("192.168.68.50", "255.255.255.0", "192.168.68.254", lan)).toMatch(
      /LAN subnet/,
    );
  });
});

describe("checkIpv4State", () => {
  const read = (w: object) => ({ wan: w });
  const lan = { lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" } };
  it("refuses a type change with its own shape name", () => {
    const r = checkIpv4State(wan(stat), read({ dial_type: "dynamic_ip" }), lan);
    expect(r).toMatchObject({ ok: false });
    expect((r as { why: string }).why).toMatch(/type-change/);
  });
  it("passes a same-type body and a ping", () => {
    expect(checkIpv4State(wan(dyn), read({ dial_type: "dynamic_ip" }), lan)).toMatchObject({
      ok: true,
    });
    expect(
      checkIpv4State(wan({ enable_ping: true }), read({ dial_type: "pppoe" }), lan),
    ).toMatchObject({ ok: true });
  });
  it("refuses a static address in the LAN subnet", () => {
    const body = wan({
      ...stat,
      ip_info: { ...stat.ip_info, ip: "192.168.68.5", gateway: "192.168.68.254" },
    });
    expect(checkIpv4State(body, read({ dial_type: "static_ip" }), lan)).toMatchObject({
      ok: false,
    });
  });
});

describe("the mtu shape counts only when the MTU changes", () => {
  const pppoe = {
    dial_type: "pppoe",
    support_mtu_size: true,
    enable_auto_dns: true,
    mtu_size: 1480,
  };
  const read = { wan: { dial_type: "pppoe", mtu_size: 1480 } };
  const lan = { lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" } };
  const manual = { ...pppoe, enable_auto_dns: false, ip_info: { dns1: "1.1.1.1", dns2: "" } };

  it("a PPPoE write-back and a PPPoE DNS change are m4-verified shapes", () => {
    for (const body of [pppoe, manual]) {
      const r = checkIpv4State(wan(body), read, lan);
      expect(r.ok).toBe(true);
      expect(weakIpv4Shapes((r as { shapes: Ipv4Shape[] }).shapes)).toEqual([]);
    }
  });
  it("a changed (or unreported) MTU is the mtu shape, which is not verified", () => {
    for (const rd of [
      { wan: { dial_type: "pppoe", mtu_size: 1492 } },
      { wan: { dial_type: "pppoe" } },
    ]) {
      const r = checkIpv4State(wan(pppoe), rd, lan) as { ok: true; shapes: Ipv4Shape[] };
      expect(r.shapes).toContain("mtu");
      expect(r.shapes.filter((x) => IPV4_SHAPE_GRADES[x] !== "m4-verified")).toEqual(["mtu"]);
    }
  });
  it("the other types stay unverified whatever the MTU", () => {
    const r = checkIpv4State(wan(dyn), { wan: { dial_type: "dynamic_ip", mtu_size: 1500 } }, lan);
    expect(weakIpv4Shapes((r as { shapes: Ipv4Shape[] }).shapes)).toEqual(["type-dynamic"]);
  });
});

describe("rollback precondition skips ISP-assigned ip_info", () => {
  it("only while the forward write left auto DNS on", () => {
    expect(ipv4SkipsPrecondition(wan(dyn))("wan.ip_info.dns1")).toBe(true);
    expect(ipv4SkipsPrecondition(wan(dyn))("wan.dial_type")).toBe(false);
    expect(ipv4SkipsPrecondition(wan(stat))("wan.ip_info.dns1")).toBe(false);
  });
});

describe("IPV6_SET bodies split into not-template and outside-apk", () => {
  it("flags app bodies that are not a verified whole body as not-template", () => {
    const own = {
      dial_type: "pppoev6",
      get_addr_type: "auto",
      enable_auto_dns: true,
      enable_prefix_delegation: true,
      enable_share_ipv4: true,
    };
    // the app's lead request without lan is fine; one without PD is not the verified body
    const { enable_prefix_delegation: _pd, ...noPd } = own;
    expect(weakIpv6Shapes({ enable_ipv6: true, wan: noPd })).toEqual(["not-template"]);
    expect(ipv6ApkProblem({ enable_ipv6: true, wan: noPd })).toBeNull();
    expect(weakIpv6Shapes({ enable_ipv6: true, wan: { dial_type: "bridge" }, lan: {} })).toEqual(
      expect.arrayContaining(["not-template", "bridge"]),
    );
  });
  it("grades anything the app never sends as outside-apk only", () => {
    const outside = (p: unknown) => {
      expect(ipv6ApkProblem(p)).not.toBeNull();
      expect(weakIpv6Shapes(p)).toEqual(["outside-apk"]);
    };
    outside({ enable_ipv6: true });
    outside({ enable_ipv6: true, wan: { enable_auto_dns: true } }); // no dial_type
    outside({ enable_ipv6: false, wan: {} });
    outside({ enable_ipv6: "yes" });
    outside({ enable_ipv6: true, wan: { dial_type: "static" } });
    outside({ enable_ipv6: true, wan: { dial_type: "6to4", get_addr_type: "auto" } });
    outside({ enable_ipv6: true, wan: { dial_type: "bridge", enable_auto_dns: true } });
    outside({ enable_ipv6: true, wan: { dial_type: "dynamic_ipv6", get_addr_type: "dhcp" } });
    outside({ enable_ipv6: true, wan: { dial_type: "dynamic_ipv6", enable_auto_dns: "no" } });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "dynamic_ipv6", enable_auto_dns: false, ip_info: { ip: "2001:db8::1" } },
    });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "dynamic_ipv6", enable_auto_dns: true, ip_info: { dns1: "2001:db8::1" } },
    });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "dynamic_ipv6", user_info: { username: "a" } },
    });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "pppoev6", enable_share_ipv4: true, user_info: { username: "a" } },
    });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "pppoev6", enable_share_ipv4: false, user_info: {} },
    });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "pppoev6", enable_share_ipv4: false, user_info: { username: 1 } },
    });
    outside({
      enable_ipv6: true,
      wan: { dial_type: "pppoev6", enable_share_ipv4: false, user_info: { auto_config: false } },
    });
    outside({ enable_ipv6: true, wan: { dial_type: "bridge" }, lan: { ip: "2001:db8::1" } });
    outside({ enable_ipv6: true, wan: { dial_type: "bridge" }, lan: { assigned_type: "dhcp" } });
    outside({ enable_ipv6: true, wan: { dial_type: "bridge" }, wan_version: 1 });
  });
  it("passes the verified bodies", () => {
    const w = {
      dial_type: "pppoev6",
      get_addr_type: "auto",
      enable_prefix_delegation: true,
      enable_auto_dns: true,
      enable_share_ipv4: true,
    };
    expect(weakIpv6Shapes({ enable_ipv6: false })).toEqual([]);
    expect(weakIpv6Shapes({ enable_ipv6: true, wan: w })).toEqual([]);
    expect(weakIpv6Shapes({ enable_ipv6: true, wan: w, lan: { assigned_type: "dhcpv6" } })).toEqual(
      [],
    );
  });
});

describe("DNS server rules", () => {
  const manual = (dns1: string) =>
    wan({ ...dyn, enable_auto_dns: false, ip_info: { dns1, dns2: "" } });
  it("refuses unspecified, broadcast, loopback and multicast", () => {
    for (const bad of ["0.0.0.0", "255.255.255.255", "127.0.0.1", "224.0.0.251"]) {
      expect(classifyIpv4Params(manual(bad)).kind, bad).toBe("refused");
    }
    expect(classifyIpv4Params(manual("1.1.1.1")).kind).toBe("ok");
  });
  it("refuses the LAN subnet (the Deco's own IP too) but not another private subnet", () => {
    const lan = { lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" } };
    const state = (dns1: string) =>
      checkIpv4State(manual(dns1), { wan: { dial_type: "dynamic_ip" } }, lan);
    expect(state("192.168.68.1").ok).toBe(false);
    expect(state("192.168.68.53").ok).toBe(false);
    expect(state("10.0.0.53").ok).toBe(true);
  });
});
