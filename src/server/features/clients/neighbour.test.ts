import { describe, expect, it } from "vite-plus/test";
import { macKey } from "../../../shared/mac.ts";
import { arpNeighbourMac, parseArp, parseWinArp } from "./neighbour.ts";

const ARP = `IP address       HW type     Flags       HW address            Mask     Device
192.168.68.104   0x1         0x2         02:00:00:00:00:aa     *        eth0
192.168.68.105   0x1         0x0         00:00:00:00:00:00     *        eth0
`;

describe("parseArp", () => {
  it("answers the MAC of a complete entry", () => {
    expect(parseArp(ARP, "192.168.68.104")).toBe(macKey("02-00-00-00-00-AA"));
  });
  it("skips incomplete entries and unknown addresses", () => {
    expect(parseArp(ARP, "192.168.68.105")).toBeUndefined();
    expect(parseArp(ARP, "192.168.68.9")).toBeUndefined();
  });
});

const WIN_ARP = `
Interface: 192.168.68.5 --- 0x7
  Internet Address      Physical Address      Type
  192.168.68.1          aa-bb-cc-dd-ee-ff     dynamic
  192.168.68.2          00-00-00-00-00-00     invalid
  192.168.68.255        ff-ff-ff-ff-ff-ff     static
`;

describe("parseWinArp", () => {
  it("answers the MAC of a row, ignoring all-zero and broadcast", () => {
    expect(parseWinArp(WIN_ARP, "192.168.68.1")).toBe(macKey("aa-bb-cc-dd-ee-ff"));
    expect(parseWinArp(WIN_ARP, "192.168.68.2")).toBeUndefined();
    expect(parseWinArp(WIN_ARP, "192.168.68.255")).toBeUndefined();
    expect(parseWinArp("No ARP Entries Found.\r\n", "192.168.68.1")).toBeUndefined();
  });
  it("answers undefined when interfaces disagree, the MAC when they agree", () => {
    const two = (b: string) =>
      `${WIN_ARP}\r\nInterface: 10.0.0.5 --- 0x9\r\n  192.168.68.1          ${b}     dynamic\r\n`;
    expect(parseWinArp(two("11-22-33-44-55-66"), "192.168.68.1")).toBeUndefined();
    expect(parseWinArp(two("aa-bb-cc-dd-ee-ff"), "192.168.68.1")).toBe(macKey("aa-bb-cc-dd-ee-ff"));
  });
});

describe.runIf(process.platform === "win32")("arpNeighbourMac on Windows", () => {
  it("answers undefined for loopback, junk and an address nobody holds, then caches", () => {
    expect(arpNeighbourMac("127.0.0.1")).toBeUndefined();
    expect(arpNeighbourMac("not an ip")).toBeUndefined();
    expect(arpNeighbourMac("203.0.113.1")).toBeUndefined();
    const t = performance.now();
    expect(arpNeighbourMac("203.0.113.1")).toBeUndefined();
    expect(performance.now() - t).toBeLessThan(20);
  });
});
