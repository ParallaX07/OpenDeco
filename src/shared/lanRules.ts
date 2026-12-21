// The app's own rules for the DHCP pool and the LAN address (docs/protocol/lan.md sections 6 and 8),
// as pure functions. The client forms, the server guards and the gate's body checks all use these,
// so a rule is defined once.

import { intToIpv4, ipv4ToInt, subnetRange } from "./ipv4.ts";

// The masks the app offers (SubnetMaskSelectActivity). Its "custom" entry is not offered here.
export const LAN_MASKS = ["255.255.255.0", "255.255.252.0", "255.255.0.0", "255.0.0.0"] as const;

// The pool must be at least this many addresses apart (end - start >= 20, the app's rule).
export const DHCP_MIN_SPAN = 20;

type Lan = { ip: string; mask: string };
export type Problem = { code: string; message: string };

// A dotted quad with no spaces or leading zeros, as the router writes it.
export const isCanonicalIpv4 = (v: string): boolean => {
  const n = ipv4ToInt(v);
  return n !== null && intToIpv4(n) === v;
};

// Not 0.x, 127.x or multicast/reserved (>= 224).
export const isUnicast = (n: number): boolean => {
  const top = n >>> 24;
  return top !== 0 && top !== 127 && top < 224;
};

// The DNS fields: empty means automatic; otherwise a unicast IPv4 address.
export function dnsProblem(v: string): string | null {
  if (v === "") return null;
  const n = ipv4ToInt(v);
  if (n === null || !isCanonicalIpv4(v)) return "Enter a valid IPv4 address, or leave it empty";
  return isUnicast(n) ? null : "That is not a usable DNS server address";
}

export type DhcpFacts = {
  lan: Lan;
  // ip_amount_in_use from the Deco's own read; null when it did not say.
  inUse: number | null;
  // Addresses the pool must keep: Address Reservations, the panel host, the Deco units.
  // `side`: "inside" (default) must stay in the new pool (a lease or a reservation); "outside" must
  // stay out of it (a static address: a pool over it would hand it to another client).
  keep: readonly { ip: string; why: string; side?: "inside" | "outside" }[];
};

// Why this pool must not be sent (empty: it may be). Lists every address it would leave out.
export function dhcpRangeProblems(start: string, end: string, f: DhcpFacts): Problem[] {
  const out: Problem[] = [];
  const s = ipv4ToInt(start);
  const e = ipv4ToInt(end);
  const lanIp = ipv4ToInt(f.lan.ip);
  const mask = ipv4ToInt(f.lan.mask);
  if (s === null || e === null || !isCanonicalIpv4(start) || !isCanonicalIpv4(end)) {
    return [{ code: "bad_ip", message: "Enter valid IPv4 addresses." }];
  }
  if (lanIp === null || mask === null) {
    return [{ code: "no_lan", message: "The Deco's network could not be read." }];
  }
  const net = subnetRange(lanIp, mask);
  for (const [label, n] of [
    ["Start IP", s],
    ["End IP", e],
  ] as const) {
    if (n < net.first || n > net.last) {
      out.push({
        code: "outside_lan",
        message: `${label} must be inside the home network (${intToIpv4(net.first + 1)} to ${intToIpv4(net.last - 1)}).`,
      });
    } else if (n === net.first || n === net.last || n === lanIp) {
      out.push({
        code: "reserved_address",
        message: `${label} cannot be the network address, the broadcast address or the Deco's own address.`,
      });
    }
  }
  if (s > e) {
    out.push({ code: "order", message: "The Start IP cannot be greater than the End IP." });
  } else if (e - s < DHCP_MIN_SPAN) {
    out.push({
      code: "too_small",
      message: `The End IP must be at least ${DHCP_MIN_SPAN} addresses after the Start IP.`,
    });
  }
  if (out.length > 0) return out;
  if (f.inUse !== null && e - s + 1 < f.inUse) {
    out.push({
      code: "below_in_use",
      message: `The pool (${e - s + 1} addresses) is smaller than the ${f.inUse} addresses in use: some devices would go offline.`,
    });
  }
  // The Deco's own address belongs to no client: a pool over it would hand it out again.
  if (lanIp >= s && lanIp <= e) {
    out.push({
      code: "contains_lan",
      message: "The pool would contain the Deco's own address.",
    });
  }
  const covered = f.keep.filter((k) => {
    const n = ipv4ToInt(k.ip);
    return k.side === "outside" && n !== null && n >= s && n <= e;
  });
  if (covered.length > 0) {
    out.push({
      code: "covers_static",
      message: `The pool would cover addresses set by hand: ${covered.map((k) => `${k.ip} (${k.why})`).join(", ")}. Another device could be given the same address.`,
    });
  }
  const left = f.keep.filter((k) => {
    const n = ipv4ToInt(k.ip);
    return k.side !== "outside" && n !== null && (n < s || n > e);
  });
  if (left.length > 0) {
    out.push({
      code: "leaves_out",
      message: `The pool would leave out: ${left.map((k) => `${k.ip} (${k.why})`).join(", ")}.`,
    });
  }
  return out;
}

// The private blocks a LAN may sit in (10/8, 172.16/12, 192.168/16).
const PRIVATE: readonly { first: number; last: number }[] = [
  { first: ipv4ToInt("10.0.0.0")!, last: ipv4ToInt("10.255.255.255")! },
  { first: ipv4ToInt("172.16.0.0")!, last: ipv4ToInt("172.31.255.255")! },
  { first: ipv4ToInt("192.168.0.0")!, last: ipv4ToInt("192.168.255.255")! },
];

// Why this LAN address and mask must not be sent, or null. `wan` lists the internet-side
// addresses (the WAN IP, its DNS servers) that must stay outside the new network.
export function lanIpProblem(ip: string, mask: string, wan: readonly string[] = []): string | null {
  const a = ipv4ToInt(ip);
  const m = ipv4ToInt(mask);
  if (a === null || !isCanonicalIpv4(ip)) return "Enter a valid IPv4 address";
  if (m === null || !(LAN_MASKS as readonly string[]).includes(mask)) {
    return "Pick one of the offered subnet masks";
  }
  const net = subnetRange(a, m);
  if (a === net.first) return "That is the network address";
  if (a === net.last) return "That is the broadcast address";
  const block = PRIVATE.find((b) => a >= b.first && a <= b.last);
  if (!block || net.first < block.first || net.last > block.last) {
    return "The whole network must be private (10.x.x.x, 172.16-31.x.x or 192.168.x.x)";
  }
  for (const w of wan) {
    const n = ipv4ToInt(w);
    if (n !== null && n >= net.first && n <= net.last) {
      return `That network includes the internet-side address ${w}`;
    }
  }
  return null;
}

// True when two networks (address + mask) share any address.
export function networksOverlap(a: Lan, b: Lan): boolean {
  const [ai, am, bi, bm] = [a.ip, a.mask, b.ip, b.mask].map(ipv4ToInt);
  if (ai === null || am === null || bi === null || bm === null) return true; // unknown: assume yes
  const x = subnetRange(ai, am);
  const y = subnetRange(bi, bm);
  return x.first <= y.last && y.first <= x.last;
}

export const inNetwork = (ip: string, net: Lan): boolean => {
  const [a, n, m] = [ip, net.ip, net.mask].map(ipv4ToInt);
  return a !== null && n !== null && m !== null && (a & m) >>> 0 === (n & m) >>> 0;
};

// A DNS server a test may hand out to every device: a public unicast address. Not this network,
// private, shared (CGNAT), loopback, link-local, multicast, reserved or broadcast.
export function isPublicUnicast(v: string): boolean {
  const n = ipv4ToInt(v);
  if (n === null) return false;
  const a = n >>> 24;
  const b = (n >>> 16) & 255;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return true;
}
