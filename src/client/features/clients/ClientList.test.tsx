// @vitest-environment jsdom
import { describe, expect, it } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { filterClients, ipv6ByMac, sortClients } from "./ClientList";

const list = [
  makeClient({ mac: "A", name: "Zed", downKBps: 5, ip: "192.168.68.9" }),
  makeClient({ mac: "B", name: "alpha", downKBps: 50, nodeName: "Kitchen" }),
  makeClient({ mac: "C", name: "Mid", downKBps: 20, online: false, ip: null }),
];

describe("client list helpers", () => {
  it("filters by name, ip and node, case-insensitively", () => {
    expect(filterClients(list, "ALP").map((c) => c.mac)).toEqual(["B"]);
    expect(filterClients(list, "68.9").map((c) => c.mac)).toEqual(["A"]);
    expect(filterClients(list, "kitchen").map((c) => c.mac)).toEqual(["B"]);
    expect(filterClients(list, "  ")).toHaveLength(3);
    const made = [makeClient({ mac: "D", vendor: "Raspberry Pi Trading Ltd" })];
    expect(filterClients(made, "raspberry")).toHaveLength(1);
  });

  it("finds a client by any of its IPv6 addresses, in full, in part, in any spelling", () => {
    const byMac = ipv6ByMac({
      readAt: 1,
      stale: false,
      prefix: null,
      clients: [{ mac: "a", ips: ["2001:db8::4", "2001:db8::abcd:5"] }],
    });
    const found = (q: string) => filterClients(list, q, byMac).map((c) => c.mac);
    expect(found("2001:db8::4")).toEqual(["A"]);
    expect(found("ABCD:5")).toEqual(["A"]);
    expect(found("2001:0DB8:0:0:0:0:ABCD:0005")).toEqual(["A"]);
    expect(found("2001:db8::7")).toEqual([]);
  });

  it("sorts by name or speed", () => {
    expect(sortClients(list, "name").map((c) => c.mac)).toEqual(["B", "C", "A"]);
    expect(sortClients(list, "down").map((c) => c.mac)).toEqual(["B", "C", "A"]);
    expect(sortClients(list, "up").map((c) => c.mac)).toHaveLength(3);
  });
});
