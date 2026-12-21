// What may reach a panel-host probe (ping, tracepath, DNS): an IP literal or a
// strict hostname. Never an option (a leading "-"), never a TP-Link host
// (the project rules: the panel never talks to TP-Link). Shared by the env parser, the
// probes and the diagnostics service, so there is one definition.

import { z } from "zod";

// A dotted-quad literal: all that may reach the IPv4 ping.
export const isIpv4 = (v: string): boolean =>
  /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(v);

const ipv6 = z.ipv6();
export const isIpv6 = (v: string): boolean => !v.startsWith("-") && ipv6.safeParse(v).success;

const LABEL = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?";
const HOSTNAME = new RegExp(`^(?:${LABEL}\\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`);
const TPLINK = /tp-?link/i;

export const isHostname = (v: string): boolean =>
  v.length <= 253 && HOSTNAME.test(v) && !TPLINK.test(v);

export type TargetKind = "ipv4" | "ipv6" | "hostname";

// null: not safe to hand to a command.
export function targetKind(v: string): TargetKind | null {
  if (isIpv4(v)) return "ipv4";
  if (isIpv6(v)) return "ipv6";
  if (isHostname(v)) return "hostname";
  return null;
}
