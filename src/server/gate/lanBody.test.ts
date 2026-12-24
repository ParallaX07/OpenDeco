import { describe, expect, it } from "vite-plus/test";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import {
  checkLanState,
  classifyDhcpParams,
  classifyLanIpParams,
  dhcpShapesAgainst,
  LAN_SHAPE_GRADES,
  isDerivedLanPath,
} from "./lanBody.ts";
import { checkPolicy } from "./policy.ts";

const DHCP = {
  start_ip: "192.168.68.100",
  end_ip: "192.168.68.250",
  dns1: "",
  dns2: "",
  gateway: "192.168.68.1",
  ip_amount_in_use: 5,
};
const reads = (over: Record<string, unknown> = {}) => ({
  dhcp: DHCP,
  lan: loadFixtures().reads.get(0x4211),
  reservations: loadFixtures().reads.get(0x40c0),
  devices: loadFixtures().reads.get(0x400f),
  ipv4: { wan: { ip_info: { ip: "203.0.113.4", mask: "255.255.255.0" } } },
  ...over,
});
const HOST = { name: "eth0", ip: "192.168.68.120", mask: "255.255.255.0" };
const HOST_NEW = { name: "eth0", ip: "192.168.70.50", mask: "255.255.255.0" };

describe("DHCP shapes against the current read", () => {
  it("DNS-only and same-value bodies are `dhcp`; a moved pool or gateway is `dhcp-pool`", () => {
    expect(dhcpShapesAgainst(DHCP, DHCP)).toEqual(["dhcp"]);
    expect(dhcpShapesAgainst({ ...DHCP, dns1: "8.8.8.8" }, DHCP)).toEqual(["dhcp"]);
    expect(dhcpShapesAgainst({ ...DHCP, start_ip: "192.168.68.111" }, DHCP)).toEqual(["dhcp-pool"]);
    expect(dhcpShapesAgainst({ ...DHCP, end_ip: "192.168.68.240" }, DHCP)).toEqual(["dhcp-pool"]);
    expect(dhcpShapesAgainst({ ...DHCP, gateway: "192.168.68.2" }, DHCP)).toEqual(["dhcp-pool"]);
    expect(dhcpShapesAgainst(DHCP, undefined)).toEqual(["dhcp-pool"]);
    expect(LAN_SHAPE_GRADES.dhcp).toBe("m4-verified");
    expect(LAN_SHAPE_GRADES["dhcp-pool"]).toBe("inferred");
  });
});

describe("DHCP_SET body", () => {
  it("is exactly the six keys of the read", () => {
    expect(classifyDhcpParams(DHCP)).toEqual({ kind: "ok", shapes: ["dhcp"] });
  });
  it.each([
    ["a lease_time", { ...DHCP, lease_time: 120 }],
    ["a missing key", { ...DHCP, gateway: undefined }],
    ["an extra key", { ...DHCP, enable: true }],
    ["a bad address", { ...DHCP, start_ip: "192.168.68.1000" }],
    ["a non-unicast DNS", { ...DHCP, dns1: "224.0.0.1" }],
    ["dns2 without dns1", { ...DHCP, dns2: "8.8.8.8" }],
    ["a pool under 20 wide", { ...DHCP, end_ip: "192.168.68.111" }],
    ["a text count", { ...DHCP, ip_amount_in_use: "5" }],
  ])("refuses %s", (_n, params) => {
    expect(classifyDhcpParams(params).kind).toBe("refused");
  });
});

describe("LAN_IP_SET body", () => {
  it("is exactly {lan_ip: {ip, mask}} with an offered mask", () => {
    expect(
      classifyLanIpParams({ lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" } }).kind,
    ).toBe("ok");
  });
  it.each([
    ["an extra key", { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" }, x: 1 }],
    ["a mask not offered", { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.128" } }],
    ["a network address", { lan_ip: { ip: "192.168.70.0", mask: "255.255.255.0" } }],
    ["a public address", { lan_ip: { ip: "8.8.8.1", mask: "255.255.255.0" } }],
    ["a flat body", { ip: "192.168.70.1", mask: "255.255.255.0" }],
  ])("refuses %s", (_n, params) => {
    expect(classifyLanIpParams(params).kind).toBe("refused");
  });
});

describe("state checks against the Deco's own reads", () => {
  it("lets a pool that keeps every reservation", () => {
    expect(checkLanState("DHCP_SET", DHCP, reads(), [HOST]).ok).toBe(true);
  });
  it("refuses a pool that leaves out a reservation, and a changed gateway", () => {
    const bad = checkLanState("DHCP_SET", { ...DHCP, start_ip: "192.168.68.105" }, reads(), [HOST]);
    expect(bad).toMatchObject({ ok: false });
    expect(
      checkLanState("DHCP_SET", { ...DHCP, gateway: "192.168.68.2" }, reads(), [HOST]).ok,
    ).toBe(false);
  });
  it("fails closed when a read is missing", () => {
    expect(checkLanState("DHCP_SET", DHCP, reads({ reservations: undefined }), [HOST]).ok).toBe(
      false,
    );
    expect(checkLanState("DHCP_SET", DHCP, reads({ dhcp: undefined }), [HOST]).ok).toBe(false);
  });
  it("refuses a LAN IP that strands a reservation", () => {
    const body = { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" } };
    const nets = [HOST, HOST_NEW];
    expect(checkLanState("LAN_IP_SET", body, reads(), nets).ok).toBe(false);
    expect(
      checkLanState("LAN_IP_SET", body, reads({ reservations: { reservation_list: [] } }), nets).ok,
    ).toBe(true);
  });
  it("needs this computer on the new network, and not on one that overlaps it", () => {
    const body = { lan_ip: { ip: "192.168.70.1", mask: "255.255.255.0" } };
    const r = reads({ reservations: { reservation_list: [] } });
    expect(checkLanState("LAN_IP_SET", body, r, [HOST]).ok).toBe(false);
    expect(checkLanState("LAN_IP_SET", body, r, null).ok).toBe(false);
    const docker = { name: "docker0", ip: "192.168.70.9", mask: "255.255.0.0" };
    expect(checkLanState("LAN_IP_SET", body, r, [HOST, HOST_NEW, docker]).ok).toBe(false);
    // an unchanged write-back needs nothing of the host
    const same = { lan_ip: { ip: "192.168.68.1", mask: "255.255.255.0" } };
    expect(checkLanState("LAN_IP_SET", same, r, null).ok).toBe(true);
  });
  it("keeps a static computer out of the pool and a leased one in it", () => {
    const none = reads({ reservations: { reservation_list: [] } });
    const fixed = [{ name: "eth0", ip: "192.168.68.50", mask: "255.255.255.0" }];
    const check = (start: string, nets = fixed) =>
      checkLanState("DHCP_SET", { ...DHCP, start_ip: start }, none, nets);
    // static host at .50, pool .100-.250 now: a pool that grows over it is refused
    expect(check("192.168.68.40")).toMatchObject({ ok: false });
    expect((check("192.168.68.40") as { why: string }).why).toMatch(/set by hand/);
    expect(check("192.168.68.111").ok).toBe(true);
    // leased host at .120: a pool that drops it is refused
    expect(check("192.168.68.130", [HOST]).ok).toBe(false);
    expect(check("192.168.68.111", [HOST]).ok).toBe(true);
  });
  it("keeps this computer and every Deco unit in the pool, wherever they are now", () => {
    // the Deco unit at .250 and this computer at .120
    expect(
      checkLanState("DHCP_SET", { ...DHCP, end_ip: "192.168.68.240" }, reads(), [HOST]).ok,
    ).toBe(false);
    expect(
      checkLanState("DHCP_SET", { ...DHCP, start_ip: "192.168.68.130" }, reads(), [HOST]).ok,
    ).toBe(false);
    expect(checkLanState("DHCP_SET", DHCP, reads(), []).ok).toBe(false); // host unknown
  });
  it("marks the echoed fields as not settings", () => {
    expect(isDerivedLanPath("DHCP_SET", "gateway")).toBe(true);
    expect(isDerivedLanPath("DHCP_SET", "start_ip")).toBe(false);
    expect(isDerivedLanPath("LAN_IP_SET", "gateway")).toBe(false);
  });
});

describe("the gate policy", () => {
  const base = {
    area: "lan",
    read: "DHCP_GET",
    enabledAreas: ["lan"],
    confirm: "dhcp",
    allowUnverified: false,
    stopped: undefined,
  } as const;
  const guarded = new Set([0x4214, 0x4212]);
  it("refuses a bad body, then the guarded tier; both shapes are m4-verified", () => {
    const run = (write: string, params: unknown, extra = {}) =>
      checkPolicy({ ...base, write, params, ...extra });
    expect(() => run("DHCP_SET", { ...DHCP, lease_time: 1 }, { enabledGuarded: guarded })).toThrow(
      /refused/,
    );
    expect(() => run("DHCP_SET", DHCP, { enabledGuarded: new Set<number>() })).toThrow(
      /guarded|not enabled/i,
    );
    expect(() => run("DHCP_SET", DHCP, { enabledGuarded: guarded })).not.toThrow();
  });
});
