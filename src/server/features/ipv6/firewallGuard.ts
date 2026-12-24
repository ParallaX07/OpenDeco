// Server-side checks for a new IPv6 firewall rule, run before anything is sent. The shared schema
// has checked the shapes; these need the Deco's own state and this computer's addresses.

import { networkInterfaces } from "node:os";
import { canonicalV6, v6Net64, v6OnNet } from "../../../shared/ipv6Addr.ts";
import type { FirewallRule, Ipv6Read } from "../../../shared/schemas/ipv6.ts";

export function localHostV6(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((i) => i.family === "IPv6" && !i.internal)
    .map((i) => i.address);
}

// The Deco writes its own addresses with a length ("2001:db8::2/64").
const bare = (v: string | undefined) => canonicalV6((v ?? "").split("/")[0]!);

// Whether a rule may name this canonical address at all: on the Deco's /64 and not the Deco's own.
export function lanAddressRefusal(
  v6: Ipv6Read,
  ip: string,
): "no_prefix" | "outside_lan" | "deco_address" | null {
  const prefix = bare(String(v6.lan?.prefix ?? ""));
  if (prefix === null) return "no_prefix";
  // ceiling: the home network is one /64 (SLAAC needs it, and the M4 reports /64). Revisit if a
  // Deco reports another length. This also refuses ::, multicast, link-local and other networks.
  if (v6Net64(ip) !== v6Net64(prefix)) return "outside_lan";
  // The M4 has reported its LAN address both as link-local and on the prefix: refuse the same
  // interface id on the home network too, and the usual router address ::1.
  // ceiling: a satellite Deco's IPv6 address is in no read, so it cannot be refused. Add it if a
  // firmware reports one.
  const reported = [bare(v6.lan?.ip), bare(v6.wan?.ip_info?.ip)].filter((a) => a !== null);
  const own = [
    prefix,
    v6OnNet(prefix, "::"),
    v6OnNet(prefix, "::1"),
    ...reported,
    ...reported.map((a) => v6OnNet(prefix, a)),
  ];
  return own.includes(ip) ? "deco_address" : null;
}

const LAN_REFUSALS = {
  no_prefix: "The Deco's IPv6 prefix could not be read.",
  outside_lan: "That address is not on the Deco's IPv6 network.",
  deco_address: "That address belongs to the Deco: its own ports are never opened.",
} as const;

export type FirewallGuardInput = {
  rule: FirewallRule;
  v6: Ipv6Read;
  existing: readonly { ip?: string; port?: string | number; protocol?: string }[];
  hostV6: readonly string[];
  panelPort: number;
};

// Why this rule must not be sent (null: it may be).
export function checkFirewallRule(
  i: FirewallGuardInput,
): { reason: string; message: string } | null {
  const no = (reason: string, message: string) => ({ reason, message });
  const ip = canonicalV6(i.rule.ip);
  if (ip === null) return no("bad_ip", "Enter an IPv6 address.");
  const refusal = lanAddressRefusal(i.v6, ip);
  if (refusal) return no(refusal, LAN_REFUSALS[refusal]);
  if (i.rule.port === i.panelPort && i.hostV6.some((h) => canonicalV6(h) === ip)) {
    return no(
      "panel_port",
      `Port ${i.panelPort} is the panel's own: opening it would put the panel on the internet.`,
    );
  }
  const clash = i.existing.some(
    (e) =>
      canonicalV6(e.ip ?? "") === ip &&
      Number(e.port) === i.rule.port &&
      (e.protocol === i.rule.protocol || e.protocol === "all"),
  );
  return clash ? no("duplicate", "A rule already opens that port on that device.") : null;
}
