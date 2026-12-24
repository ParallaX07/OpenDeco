// IPv6 literals in one spelling, so the same address typed two ways compares equal.

import { z } from "zod";

const literal = z.ipv6();
export const isV6 = (v: string): boolean => literal.safeParse(v).success;

// RFC 5952 (lowercase, zeros compressed), or null when it is not an IPv6 literal.
export function canonicalV6(v: string): string | null {
  return isV6(v) ? new URL(`http://[${v}]`).hostname.slice(1, -1) : null;
}

// The Deco may write an address with its network length ("2001:db8::2/64").
export const strip64 = (v: string): string => v.replace(/\/64$/, "");

// The eight groups, or null.
function groups(v: string): string[] | null {
  const c = canonicalV6(v);
  if (c === null) return null;
  const [left = "", right] = c.split("::");
  const l = left === "" ? [] : left.split(":");
  const r = right ? right.split(":") : [];
  const zeros = right === undefined ? 0 : 8 - l.length - r.length;
  return [...l, ...Array<string>(zeros).fill("0"), ...r];
}

// The first 64 bits (the network), four groups, or null.
export const v6Net64 = (v: string): string | null => groups(v)?.slice(0, 4).join(":") ?? null;

// `host`'s last 64 bits (its interface id) on `net`'s network, or null.
export function v6OnNet(net: string, host: string): string | null {
  const n = groups(net);
  const h = groups(host);
  return n && h ? canonicalV6([...n.slice(0, 4), ...h.slice(4)].join(":")) : null;
}

// A row's short form. The end is what tells devices apart, so it always stays: on `prefix`'s
// /64 only the last two groups ("…c:d"), off it the first group and those ("fe80…c:d"),
// unless the address as written is already that short.
export function shortV6(v: string, prefix: string | null): string {
  const g = groups(v);
  if (!g) return v;
  const end = `${g[6]}:${g[7]}`;
  if (prefix && v6Net64(prefix) === g.slice(0, 4).join(":")) return `…${end}`;
  const short = `${g[0]}…${end}`;
  return short.length < v.length ? short : v;
}
