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

  it("seeds every m4-read opcode of the sweep that the app's table knows, as a read", () => {
    const rows = [...capabilities.matchAll(/^\| 0x([0-9A-F]{4}) \| `[^`]+` \| m4-read/gm)].map(
      (m) => parseInt(m[1]!, 16),
    );
    expect(rows).toHaveLength(63);
    const registered = new Map(REGISTRY.map((e) => [e.opcode, e]));
    const missing = rows.filter((op) => !registered.has(op));
    // the three the denylist's opcode-table rule refuses: not in deco-opcodes.json
    expect(missing.sort((a, b) => a - b)).toEqual([0x4061, 0x4063, 0x4240]);
    for (const op of missing) expect(denyReason(op)).toMatch(/opcode table/);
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
          "IPV4_SET", // per shape: only ping (gate/ipv4Body.ts)
        ].includes(w.name)
          ? "m4-verified"
          : // app-derived (3.10.795) only: no source has run them on any Deco (wan.md).
            [
                "MAC_CLONE_SET",
                "FIXED_WAN_PORT_SET",
                "VLAN_SET",
                "IPV6_FIREWALL_LIST_MODIFY",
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
