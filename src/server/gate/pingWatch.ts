// The panel host's own pings of the Decos: a second witness beside the node list, which can keep
// saying "connected" while a satellite reboots (live, 22 Dec 2026, docs/protocol/nodes.md 2).
// A Deco that never answered gives no evidence either way.

import { deviceListResultSchema } from "../../shared/schemas/deviceList.ts";
import { isIpv4 } from "../../shared/probeTarget.ts";
import type { Probe } from "../features/connectivity/connectivity.ts";
import { limits } from "../limits.ts";

export type Ping = Probe["ping"];

// Pings stay on the LAN: a private IPv4 literal or nothing.
const isLanIpv4 = (ip: string) =>
  isIpv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);

// The Decos' LAN addresses in a DEVICE_LIST_GET result (`ids`: only these; `role`: only that).
export function decoIps(
  nodeList: unknown,
  only: { ids?: readonly string[]; role?: string } = {},
): string[] {
  const parsed = deviceListResultSchema.safeParse(nodeList);
  if (!parsed.success) return [];
  return parsed.data.device_list
    .filter((n) => !only.ids || only.ids.includes(n.device_id ?? ""))
    .filter((n) => !only.role || n.role === only.role)
    .flatMap((n) => (n.ip && isLanIpv4(n.ip) ? [n.ip] : []));
}

const pingOnce = (ping: Ping, ip: string) => ping(ip).catch(() => "unavailable" as const);

// One ping each: the addresses that replied.
export async function replying(ping: Ping | undefined, ips: readonly string[]): Promise<string[]> {
  if (!ping) return [];
  const results = await Promise.all(ips.map((ip) => pingOnce(ping, ip)));
  return ips.filter((_, i) => results[i] === "reply");
}

// Pings each address every watchPingGapMs until stop(). `control`: an address that stays up
// (the main Deco), pinged in the same round: a miss counts towards away only if it replied, so
// this host losing its own network is no evidence. `known`: the addresses replied already, so
// each is silent until it replies again.
export function watchPings(
  ping: Ping | undefined,
  ips: readonly string[],
  now: () => number,
  { control, known = false }: { control?: string; known?: boolean } = {},
) {
  const seen = ips.map((ip) => ({
    ip,
    answered: known,
    silent: known,
    missed: 0,
    missedSince: 0,
  }));
  let awayAt: number | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const round = async (send: Ping) => {
    const at = now();
    const [up, ...results] = await Promise.all([
      control === undefined ? "unavailable" : pingOnce(send, control),
      ...seen.map((s) => pingOnce(send, s.ip)),
    ]);
    seen.forEach((s, i) => {
      if (results[i] === "reply") {
        s.answered = true;
        s.silent = false;
        s.missed = 0;
      } else if (results[i] === "no_reply" && s.answered) {
        s.silent = true;
        if (up !== "reply") return;
        if (s.missed === 0) s.missedSince = at;
        s.missed += 1;
        if (s.missed >= limits.rebootPingMisses) awayAt ??= s.missedSince;
      }
    });
    if (!stopped) timer = setTimeout(() => void round(send), limits.watchPingGapMs);
  };
  if (ping && seen.length > 0) void round(ping);
  return {
    // When a Deco that had replied first stopped, for rebootPingMisses counted misses in a row.
    awayAt: () => awayAt,
    // Every Deco replied, and is replying now.
    replying: () => seen.length > 0 && seen.every((s) => s.answered && !s.silent),
    // A Deco that had replied is not replying now.
    silent: () => seen.some((s) => s.silent),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
