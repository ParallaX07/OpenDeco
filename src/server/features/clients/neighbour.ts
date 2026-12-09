// The MAC behind a LAN address, from the panel host's own ARP table. The Deco's
// client list can keep a client's old IP after it renews its lease, so the
// requester is matched by MAC as well as by IP. Read locally; nothing is sent.

import { readFileSync } from "node:fs";
import { macKey } from "../../../shared/mac.ts";

export type NeighbourMac = (ip: string) => string | undefined;

// Linux /proc/net/arp: "IP  HW-type  Flags  HW-address  Mask  Device".
// Flags 0x0 is an incomplete entry. Answers a macKey, or undefined.
export function parseArp(text: string, ip: string): string | undefined {
  for (const line of text.split("\n").slice(1)) {
    const [addr, , flags, mac] = line.trim().split(/\s+/);
    if (addr !== ip || flags === "0x0" || !mac) continue;
    const key = macKey(mac);
    return key !== "" && !/^0+$/.test(key) ? key : undefined;
  }
  return undefined;
}

export const arpNeighbourMac: NeighbourMac = (ip) => {
  try {
    return parseArp(readFileSync("/proc/net/arp", "utf8"), ip);
  } catch {
    return undefined; // not Linux, or no /proc: fall back to the IP match
  }
};
