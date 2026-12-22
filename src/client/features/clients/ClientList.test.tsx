// @vitest-environment jsdom
import { describe, expect, it } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { filterClients, sortClients } from "./ClientList";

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

  it("sorts by name or speed", () => {
    expect(sortClients(list, "name").map((c) => c.mac)).toEqual(["B", "C", "A"]);
    expect(sortClients(list, "down").map((c) => c.mac)).toEqual(["B", "C", "A"]);
    expect(sortClients(list, "up").map((c) => c.mac)).toHaveLength(3);
  });
});
