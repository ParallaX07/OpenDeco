import { describe, expect, it } from "vite-plus/test";
import { macKey } from "../../../shared/mac.ts";
import { parseArp } from "./neighbour.ts";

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
