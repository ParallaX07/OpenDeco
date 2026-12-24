import { describe, expect, it } from "vite-plus/test";
import { findMenuItem, flattenMenu, menuGroups, moreMenu, parentOf, searchMenu } from "./menu";

const ids = (items: { id: string }[]) => items.map((i) => i.id);

// Our own grouping by task.
describe("more menu", () => {
  it("groups the menu", () => {
    expect(menuGroups.map((g) => [g.label, ids(moreMenu[g.id])])).toEqual([
      ["Shortcuts", ["monthly-report", "qos", "eco-mode", "schedules"]],
      [
        "Wi-Fi",
        [
          "wifi-settings",
          "guest-network",
          "iot-network",
          "wps",
          "network-optimization",
          "fast-roaming",
          "beamforming",
        ],
      ],
      ["Internet", ["internet-connection", "network-diagnostics", "connection-history"]],
      ["Devices", ["block-list", "device-isolation", "address-reservation"]],
      ["System", ["system", "led-control", "advanced", "about"]],
      [
        "Not available",
        ["deco-lab", "vpn", "connection-notifications", "managers", "operation-mode"],
      ],
    ]);
    expect(findMenuItem("advanced")?.children?.map((c) => [c.section, c.id])).toEqual([
      ["Port forwarding", "port-forwarding"],
      ["Port forwarding", "upnp"],
      ["Port forwarding", "sip-alg"],
      ["Local network", "lan-ip"],
      ["Local network", "dhcp-server"],
      ["Internet", "ddns"],
      ["Internet", "static-routing"],
      ["Internet", "wan-port"],
      ["Internet", "iptv-vlan"],
      ["Internet", "mac-clone"],
    ]);
  });

  it("keeps every feature once, with its status", () => {
    const by = (status: string) => ids(flattenMenu().filter((i) => i.status === status)).toSorted();
    expect(by("coming")).toEqual(["vpn"]);
    expect(by("unavailable")).toEqual(
      ["connection-notifications", "deco-lab", "managers", "operation-mode"].toSorted(),
    );
    expect(by("built")).toEqual(
      [
        "about",
        "address-reservation",
        "advanced",
        "beamforming",
        "block-list",
        "connection-history",
        "ddns",
        "device-isolation",
        "dhcp-server",
        "eco-mode",
        "fast-roaming",
        "guest-network",
        "internet-connection",
        "internet-ipv4",
        "internet-ipv6",
        "iot-network",
        "iptv-vlan",
        "lan-ip",
        "led-control",
        "mac-clone",
        "monthly-report",
        "network-diagnostics",
        "network-optimization",
        "port-forwarding",
        "qos",
        "schedules",
        "sip-alg",
        "static-routing",
        "system",
        "upnp",
        "wan-port",
        "wifi-settings",
        "wps",
      ].toSorted(),
    );
  });

  it("has unique ids", () => {
    const all = ids(flattenMenu());
    expect(new Set(all).size).toBe(all.length);
  });

  it("finds parents and filters by title", () => {
    expect(parentOf("port-forwarding")?.id).toBe("advanced");
    expect(parentOf("fast-roaming")).toBeUndefined();
    // Only real matches: not the parent of a hit.
    expect(ids(searchMenu("port forw"))).toEqual(["port-forwarding"]);
    expect(ids(searchMenu("month"))).toEqual(["monthly-report"]);
    expect(ids(searchMenu("internet conn"))).toEqual([
      "internet-connection",
      "internet-ipv4",
      "internet-ipv6",
    ]);
    expect(ids(searchMenu("nat"))).toEqual(["port-forwarding", "upnp", "sip-alg"]);
    expect(searchMenu("zzz")).toEqual([]);
  });
});
