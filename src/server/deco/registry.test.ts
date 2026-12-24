import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { GUARDED, NEVER, denyReason } from "./denylist.ts";
import { EXPECTED_FIRMWARE, REGISTRY, getEntry } from "./registry.ts";

const capabilities = readFileSync(
  new URL("../../../docs/capabilities.md", import.meta.url),
  "utf8",
);

describe("registry", () => {
  it("has unique names (UPPER_SNAKE) and unique opcodes", () => {
    expect(new Set(REGISTRY.map((e) => e.name)).size).toBe(REGISTRY.length);
    expect(new Set(REGISTRY.map((e) => e.opcode)).size).toBe(REGISTRY.length);
    for (const e of REGISTRY) expect(e.name).toMatch(/^[A-Z][A-Z0-9_]+$/);
  });

  it("never lists an opcode the denylist refuses", () => {
    for (const e of REGISTRY) {
      expect(denyReason(e.opcode), e.name).toBeNull();
      expect(NEVER.has(e.opcode), e.name).toBe(false);
    }
  });

  it("flags every guarded opcode, and only those", () => {
    for (const e of REGISTRY) expect(e.guarded, e.name).toBe(GUARDED.has(e.opcode));
    expect(getEntry("IPV6_SET")?.guarded).toBe(true);
    expect(getEntry("WIRELESS_SET")?.guarded).toBe(true);
    expect(getEntry("AUTO_LED_SET")?.guarded).toBe(false);
  });

  // Every write that can cut the internet or the LAN is watched (Keep Changes / Revert, with the
  // snapshot sent back on a failed connectivity check or no answer). IPV6_SET was not, and
  // turning IPv6 on took the user's PPPoE line down (19 Dec 2026). The set is explicit: it is
  // the guarded writes that re-dial the WAN or re-address the LAN. A write not built yet is
  // skipped here, so adding its registry entry without `rollback: true` fails this test.
  const CUTS_THE_LINE = [
    "IPV4_SET",
    "IPV6_SET",
    "MAC_CLONE_SET",
    "FIXED_WAN_PORT_SET",
    "VLAN_SET",
    "IPTV_SET",
    "LAN_IP_SET",
    "DHCP_SET",
    "SMART_DHCP_SET",
    "WAN_SET",
    "DSL_WAN_SET",
    "WAN_ISP_SET",
    "WAN_PROFILE_ADD",
    "WAN_PROFILE_MODIFY",
    "WAN_PROFILE_DELETE",
    "WAN_INFO_SET",
    "LTE_BACKUP_SET",
    "COMBO_PORT_SWITCH",
  ];
  it("every write that can cut the internet or the LAN has rollback: true", () => {
    const guardedNames = new Set(GUARDED.values());
    for (const name of CUTS_THE_LINE)
      expect(guardedNames.has(name), `${name} is guarded`).toBe(true);
    for (const name of CUTS_THE_LINE) {
      const e = getEntry(name);
      if (e) expect(e.rollback, `${name} needs rollback: true`).toBe(true);
    }
    expect(getEntry("IPV6_SET")?.rollback).toBe(true);
    // The Internet Connection areas, whatever the write's name.
    for (const e of REGISTRY) {
      if (
        e.kind === "write" &&
        ["wan", "ipv6", "mac-clone", "wan-port", "iptv", "lan"].includes(e.area!)
      ) {
        expect(e.rollback, `${e.name} (area ${e.area}) needs rollback: true`).toBe(true);
      }
    }
  });

  it("seeds every m4-read opcode of the sweep that the app's table knows, as a read", () => {
    const rows = [...capabilities.matchAll(/^\| 0x([0-9A-F]{4}) \| `[^`]+` \| m4-read/gm)].map(
      (m) => parseInt(m[1]!, 16),
    );
    expect(rows).toHaveLength(66);
    const registered = new Map(REGISTRY.map((e) => [e.opcode, e]));
    const missing = rows.filter((op) => !registered.has(op));
    // two antivirus category reads left out on purpose (no security screen, user 2026-12-22); the
    // other three the denylist's opcode-table rule refuses: not in deco-opcodes.json
    expect(missing.sort((a, b) => a - b)).toEqual([0x4061, 0x4063, 0x4201, 0x4202, 0x4240]);
    for (const op of missing.filter((op) => op !== 0x4201 && op !== 0x4202))
      expect(denyReason(op)).toMatch(/opcode table/);
    for (const op of rows.filter((o) => registered.has(o))) {
      expect(registered.get(op)).toMatchObject({ kind: "read", grade: "m4-read", guarded: false });
    }
  });

  it("registers the priority writes as upstream-verified, only the writes verified on our M4 as m4-verified", () => {
    const writes = REGISTRY.filter((e) => e.kind === "write");
    expect(writes.map((w) => w.name)).toEqual(
      expect.arrayContaining(["AUTO_LED_SET", "CLIENT_LIST_SET", "IPV6_SET", "WIRELESS_SET"]),
    );
    for (const w of writes) {
      expect(w.grade).toBe(
        [
          "AUTO_LED_SET",
          "IPV6_SET",
          "IP_RESERVATION_LIST_ADD",
          "IP_RESERVATION_MODIFY",
          "IP_RESERVATION_LIST_REMOVE",
          "CLIENT_LIST_SET",
          "CLIENT_LIST_BLOCK",
          "BLOCKED_LIST_UNBLOCK",
          "WIRELESS_SET",
          "FAST_ROAMING_SET",
          "BEAMFORMING_SET",
          "ECO_MODE_SETTINGS_SET", // per shape: on and off (gate/ecoBody.ts)
          "IPV4_SET", // per shape: only ping (gate/ipv4Body.ts)
          "UPNP_SET",
          "SIP_ALG_SET",
          "PORT_FORWARDING_ADD",
          "PORT_FORWARDING_MODIFY",
          "PORT_FORWARDING_DELETE",
          "ROUTE_STATIC_ADD",
          "ROUTE_STATIC_MODIFY",
          "ROUTE_STATIC_REMOVE",
          "DHCP_SET",
          "NICKNAME_SET",
          "NETWORK_OPTIMIZATION_OPTIMIZE",
          "DEVICE_LIST_REBOOT", // one satellite (gate/nodeBody.ts)
          "CLIENT_ISOLATION_SET", // jobs 116 and 119
          "IPV6_FIREWALL_LIST_ADD", // jobs 129-134, one rule (gate/firewallBody.ts)
          "IPV6_FIREWALL_LIST_MODIFY", // jobs 135-137
          "IPV6_FIREWALL_LIST_REMOVE",
          "BANDWIDTH_SET", // jobs 124-125, QoS on before and after (gate/qosBody.ts)
        ].includes(w.name)
          ? "m4-verified"
          : // app-derived (3.10.795) only: no source has run them on any Deco (wan.md).
            [
                "MAC_CLONE_SET",
                "FIXED_WAN_PORT_SET",
                "VLAN_SET",
                "IPV6_FIREWALL_LIST_MODIFY",
                "DDNS_SET",
                "LAN_IP_SET",
                "REBOOT_SCHEDULE_SET",
                "CLIENT_LIST_REMOVE",
                "WPS_SET",
              ].includes(w.name)
            ? "inferred"
            : "upstream-verified",
      );
    }
  });

  it("bakes in the firmware that docs/capabilities.md records", () => {
    expect(capabilities).toContain(EXPECTED_FIRMWARE);
  });
});

describe("write metadata", () => {
  it("every write names its area and the reads the gate snapshots, all real reads", () => {
    for (const w of REGISTRY.filter((e) => e.kind === "write")) {
      expect(w.area, w.name).toMatch(/^[a-z0-9-]+$/);
      expect(w.snapshotReads?.length, w.name).toBeGreaterThan(0);
      for (const r of w.snapshotReads!) expect(getEntry(r)?.kind, `${w.name} -> ${r}`).toBe("read");
    }
  });

  it("the LED write is non-disruptive in area led; IPv6 and Wi-Fi are disruptive", () => {
    expect(getEntry("AUTO_LED_SET")).toMatchObject({
      area: "led",
      disruptive: false,
      snapshotReads: ["AUTO_LED_GET"],
    });
    expect(getEntry("IPV6_SET")).toMatchObject({
      area: "ipv6",
      disruptive: true,
      confirmWord: "ipv6",
      snapshotReads: [
        "IPV6_GET",
        "INTERNET_GET",
        "IPV6_FIREWALL_LIST_GET",
        "IPV4_GET",
        "IPV6_CLIENT_LIST_GET",
      ],
    });
    expect(getEntry("WIRELESS_SET")).toMatchObject({ area: "wifi", disruptive: true });
  });
});

it("only reboot, remove and optimize have an effect with no restore", () => {
  const effect = (name: string) => REGISTRY.filter((e) => e.effect === name).map((e) => e.opcode);
  expect(effect("reboot")).toEqual([0x4016]);
  expect(effect("remove")).toEqual([0x4090]);
  expect(effect("optimize")).toEqual([0x4250]);
});
