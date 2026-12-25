// The MAC behind a LAN address, from the panel host's own ARP table. The Deco's
// client list can keep a client's old IP after it renews its lease, so the
// requester is matched by MAC as well as by IP. Read locally; nothing is sent.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { macKey } from "../../../shared/mac.ts";
import { isIpv4 } from "../../../shared/probeTarget.ts";
import { limits } from "../../limits.ts";
import { winToolEnv, winToolPath } from "../connectivity/winTools.ts";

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

// Windows `arp -a <ip>`: "  192.168.68.1          aa-bb-cc-dd-ee-ff     dynamic" under an
// "Interface: ..." heading per adapter. Language neutral (rows are matched by shape).
// This feeds a safety guard, so it never guesses: all-zero and broadcast MACs are
// skipped, and rows on several interfaces that disagree answer undefined.
export function parseWinArp(text: string, ip: string): string | undefined {
  const found = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const [addr, mac] = line.trim().split(/\s+/);
    if (addr !== ip || !mac || !/^[0-9a-f]{2}(?:-[0-9a-f]{2}){5}$/i.test(mac)) continue;
    const key = macKey(mac);
    if (key !== "" && !/^0+$/.test(key) && !/^f+$/i.test(key)) found.add(key);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

const winCache = new Map<string, { at: number; mac: string | undefined }>();

function winNeighbourMac(ip: string): string | undefined {
  if (!isIpv4(ip) || ip.startsWith("127.")) return undefined;
  const hit = winCache.get(ip);
  if (hit && Date.now() - hit.at < limits.neighbourArpCacheTtlMs) return hit.mac;
  let mac: string | undefined;
  try {
    const out = execFileSync(winToolPath("ARP.EXE"), ["-a", ip], {
      env: winToolEnv(),
      windowsHide: true,
      timeout: limits.neighbourArpTimeoutMs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    mac = parseWinArp(out, ip);
  } catch {
    mac = undefined; // tool missing or timed out: fall back to the IP match
  }
  winCache.set(ip, { at: Date.now(), mac });
  return mac;
}

export const arpNeighbourMac: NeighbourMac = (ip) => {
  if (process.platform === "win32") return winNeighbourMac(ip);
  try {
    return parseArp(readFileSync("/proc/net/arp", "utf8"), ip);
  } catch {
    return undefined; // not Linux, or no /proc: fall back to the IP match
  }
};
