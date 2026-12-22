import { describe, expect, it } from "vite-plus/test";
import { filterMenu, findMenuItem, flattenMenu, moreMenu, parentOf } from "./menu";

const ids = (items: { id: string }[]) => items.map((i) => i.id);

// docs/parity.md "More tab (in app order)" and "More -> Advanced (in app order)".
describe("more menu", () => {
  it("keeps the app's order", () => {
    expect(ids(moreMenu.tiles)).toEqual(["deco-lab", "monthly-report", "eco-mode", "qos"]);
    expect(ids(moreMenu.group1)).toEqual([
      "wifi-settings",
      "guest-network",
      "iot-network",
      "wps",
      "internet-connection",
      "block-list",
      "device-isolation",
      "network-optimization",
      "network-diagnostics",
      "connection-history",
      "vpn",
      "advanced",
    ]);
    expect(ids(moreMenu.group2)).toEqual([
      "connection-notifications",
      "managers",
      "led-control",
      "system",
      "schedules",
      "about",
    ]);
    expect(ids(findMenuItem("advanced")?.children ?? [])).toEqual([
      "operation-mode",
      "wan-port",
      "static-routing",
      "iptv-vlan",
      "mac-clone",
      "ddns",
      "lan-ip",
      "dhcp-server",
      "address-reservation",
      "fast-roaming",
      "beamforming",
      "nat-forwarding",
    ]);
  });

  it("marks won't-do items unavailable and builds only About", () => {
    expect(findMenuItem("connection-notifications")?.status).toBe("unavailable");
    expect(findMenuItem("managers")?.status).toBe("unavailable");
    expect(
      flattenMenu()
        .filter((i) => i.status === "built")
        .map((i) => i.id),
    ).toEqual([
      "monthly-report",
      "eco-mode",
      "qos",
      "wifi-settings",
      "guest-network",
      "iot-network",
      "wps",
      "internet-connection",
      "internet-ipv4",
      "internet-ipv6",
      "block-list",
      "device-isolation",
      "network-optimization",
      "network-diagnostics",
      "connection-history",
      "advanced",
      "wan-port",
      "static-routing",
      "iptv-vlan",
      "mac-clone",
      "ddns",
      "lan-ip",
      "dhcp-server",
      "address-reservation",
      "fast-roaming",
      "beamforming",
      "nat-forwarding",
      "port-forwarding",
      "sip-alg",
      "upnp",
      "led-control",
      "system",
      "schedules",
      "about",
    ]);
  });

  it("has unique ids", () => {
    const all = ids(flattenMenu());
    expect(new Set(all).size).toBe(all.length);
  });

  it("finds parents and filters by title", () => {
    expect(parentOf("port-forwarding")?.id).toBe("nat-forwarding");
    const hit = filterMenu(moreMenu.group1, "port forw");
    expect(ids(hit)).toEqual(["advanced"]);
    expect(filterMenu(moreMenu.group1, "zzz")).toEqual([]);
    // The tiles and third-level rows are found too.
    expect(filterMenu(moreMenu.tiles, "month").map((i) => i.id)).toEqual(["monthly-report"]);
    expect(filterMenu(moreMenu.tiles, "qos").map((i) => i.id)).toEqual(["qos"]);
    expect(filterMenu(moreMenu.group1, "upnp")[0]?.children?.[0]?.children?.[0]?.id).toBe("upnp");
  });
});
