// The decisions behind setup and launch: which addresses to try or offer, and
// which mode to start in.

import type { HostNet } from "../gate/lanBody.ts";
import { isIpv4 } from "../../shared/probeTarget.ts";

// Where a Deco's main unit sits unless it was changed.
const DECO_DEFAULT = "192.168.68.1";

// A home network address: not loopback, link-local or Tailscale/CGNAT.
export function isPrivateV4(ip: string): boolean {
  if (!isIpv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export const isLoopback = (host: string): boolean =>
  host === "localhost" || host === "::1" || host.startsWith("127.");

const toInt = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
const network = (ip: string, mask: string) => (toInt(ip) & toInt(mask)) >>> 0;
const sameNetwork = (a: string, b: string, mask: string) => network(a, mask) === network(b, mask);

// Virtual machine adapters go last: phones cannot reach them.
const VIRTUAL = /vethernet|virtualbox|vmware|vmnet|docker|^br-|^veth|wsl|hyper-v|tailscale/i;

export function homeNets(nets: HostNet[]): HostNet[] {
  return nets
    .filter((n) => isPrivateV4(n.ip))
    .toSorted((a, b) => Number(VIRTUAL.test(a.name)) - Number(VIRTUAL.test(b.name)));
}

// The only addresses setup sends a discovery to: the Deco default, and the first
// address of each home network this computer is on.
export function decoCandidates(nets: HostNet[]): string[] {
  const firsts = homeNets(nets).map((n) => toIp(network(n.ip, n.mask) + 1));
  return [...new Set([DECO_DEFAULT, ...firsts])];
}

// The addresses to offer for "other devices too": those in the Deco's network when
// its address is known and any is, else all of them.
export function hostChoices(nets: HostNet[], decoIp: string | undefined): HostNet[] {
  const home = homeNets(nets);
  if (decoIp === undefined) return home;
  const near = home.filter((n) => sameNetwork(n.ip, decoIp, n.mask));
  return near.length > 0 ? near : home;
}

// `live` only for exactly that word.
export const modeFromStartMode = (text: string | undefined): "live" | "fake" =>
  text?.trim() === "live" ? "live" : "fake";

// The address to use for this run when HOST is a home address this computer no
// longer has and exactly one current address is in the same /24. Else undefined.
export function fallbackHost(host: string, nets: HostNet[]): string | undefined {
  if (!isPrivateV4(host) || nets.some((n) => n.ip === host)) return undefined;
  const same = [
    ...new Set(nets.filter((n) => sameNetwork(n.ip, host, "255.255.255.0")).map((n) => n.ip)),
  ];
  return same.length === 1 ? same[0] : undefined;
}
