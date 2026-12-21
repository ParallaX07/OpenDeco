// The connectivity check: the Deco's own view of the WAN (INTERNET_GET) plus a
// gateway ping and a DNS lookup from the panel host. A standalone function
// returning one result per step: the automatic rollback after an Internet
// Connection write uses it, and Network Diagnostics reuses it. Probes sit
// behind an injectable port so tests never touch the network.

import {
  CONNECTIVITY_STEPS,
  type ConnectivityResult,
  type ConnectivityStep,
} from "../../../shared/schemas/connectivity.ts";
import { isIpv4 } from "../../../shared/probeTarget.ts";
import { internetResultSchema } from "../../../shared/schemas/routerReads.ts";

export { isIpv4 };

export type PingResult = "reply" | "no_reply" | "unavailable";

export type Probe = {
  // One echo to `host` (an IPv4 literal). "unavailable": this host cannot
  // send a ping (no binary, no permission), which says nothing about the link.
  ping(host: string): Promise<PingResult>;
  // True when `name` resolves to at least one address.
  resolve(name: string): Promise<boolean>;
};

// --- Network Diagnostics probes (docs/protocol/diagnostics.md 2) ---

// "unavailable" in any of these: this host cannot run the tool (no binary, no
// permission). It says nothing about the link and is never a failure.
export type PingStats =
  | { status: "unavailable" }
  | {
      status: "ok";
      sent: number;
      received: number;
      lossPct: number;
      rttMinMs: number | null;
      rttAvgMs: number | null;
      rttMaxMs: number | null;
      // A don't-fragment echo was refused as too big; `mtu` is the size the
      // router or kernel named, when it named one.
      tooBig: boolean;
      mtu: number | null;
      // The host has no route to the target (no IPv6 on this LAN, say).
      noRoute: boolean;
    };

export type TracepathHop = { ttl: number; address: string | null; rttMs: number | null };
export type TracepathResult =
  | { status: "unavailable" }
  | { status: "ok"; hops: TracepathHop[]; reached: boolean; pmtu: number | null };

export type DnsLookup =
  | { status: "unavailable" }
  | { status: "ok" | "fail"; ms: number | null; addresses: number; code: string | null };

// How the panel host sends ICMP, best effort: a setuid or capable ping ("raw"),
// the kernel's unprivileged ICMP sockets ("datagram"), or neither.
export type IcmpMode = "raw" | "datagram" | "unavailable";

export type PingOptions = { count?: number; payload?: number; dontFragment?: boolean };

export type DiagnosticsProbe = Probe & {
  // Echoes to an IPv4 or IPv6 literal or a strict hostname (anything else is "unavailable").
  pingStats(host: string, opts?: PingOptions): Promise<PingStats>;
  // `tracepath -n` to the target; hops and the discovered path MTU.
  tracepath(host: string): Promise<TracepathResult>;
  // An A lookup of `name` at `server` (an IP literal), or at the system's servers.
  lookup(name: string, server?: string): Promise<DnsLookup>;
  icmpMode(): Promise<IcmpMode>;
};

export type ConnectivityDeps = {
  // The INTERNET_GET result, read through the registry (RouterPort.read).
  readInternet(): Promise<unknown>;
  probe: Probe;
  now?: () => number;
  // Name the DNS step looks up. Default: IANA's example.com.
  dnsName?: string;
};

// With these the "gateway" is the ISP's peer, which often drops echo requests.
// ceiling: a failed ping to a peer-type gateway is only a warning (the Deco's
// status and DNS still decide); a failed ping to a plain gateway fails. Revisit
// once the M4's own PPPoE peer has been pinged live.
export const PEER_TYPES = ["pppoe", "l2tp", "pptp"];

const step = (
  name: ConnectivityStep["step"],
  status: ConnectivityStep["status"],
  detail: string,
): ConnectivityStep => ({ step: name, status, detail });

export async function runConnectivityCheck(deps: ConnectivityDeps): Promise<ConnectivityResult> {
  const now = deps.now ?? Date.now;
  const steps: ConnectivityStep[] = [];

  let ip: string | undefined;
  let gateway: string | undefined;
  let peer = false;
  let readFailed = false;
  try {
    const parsed = internetResultSchema.safeParse(await deps.readInternet());
    if (!parsed.success) throw new Error("unexpected INTERNET_GET reply");
    const v4 = parsed.data.ipv4;
    const online = v4?.inet_status === "online";
    const dialed = v4?.dial_status === undefined || v4.dial_status === "connected";
    steps.push(
      online && dialed
        ? step("deco_internet", "pass", "The Deco reports the internet as online")
        : step(
            "deco_internet",
            "fail",
            `The Deco reports ${v4?.inet_status ?? "no status"} (${v4?.dial_status ?? "no dial status"})`,
          ),
    );
    ip = v4?.ip_info?.ip || undefined;
    gateway = v4?.ip_info?.gateway || undefined;
    peer = PEER_TYPES.includes(v4?.connect_type ?? "");
  } catch (err) {
    const why = err instanceof Error ? err.message : "read failed";
    // The Deco could not be asked (port shut, no link): not a failure.
    steps.push(step("deco_internet", "unknown", `Could not read the Deco's status: ${why}`));
    readFailed = true;
  }

  if (readFailed) steps.push(step("wan_address", "unknown", "The Deco's address was not read"));
  else if (!ip) steps.push(step("wan_address", "fail", "No WAN IP address"));
  else if (!gateway) {
    steps.push(
      step(
        "wan_address",
        peer ? "warn" : "fail",
        "The WAN IP is set but there is no default gateway",
      ),
    );
  } else steps.push(step("wan_address", "pass", "WAN IP and default gateway are set"));

  if (!gateway || !isIpv4(gateway)) {
    steps.push(step("gateway_ping", "skipped", "No gateway address to ping"));
  } else {
    const res = await deps.probe.ping(gateway).catch((): PingResult => "no_reply");
    const ok = res === "reply";
    steps.push(
      res === "unavailable"
        ? step("gateway_ping", "skipped", "This host cannot send a ping")
        : ok
          ? step("gateway_ping", "pass", "The gateway answers a ping")
          : peer
            ? step("gateway_ping", "warn", "The ISP gateway does not answer a ping (often normal)")
            : step("gateway_ping", "fail", "The gateway does not answer a ping"),
    );
  }

  const dnsName = deps.dnsName ?? "example.com";
  const resolved = await deps.probe.resolve(dnsName).catch(() => false);
  steps.push(
    resolved
      ? step("dns", "pass", `${dnsName} resolves`)
      : step("dns", "fail", `${dnsName} does not resolve`),
  );

  // Stable order, whatever the code above did.
  steps.sort((a, b) => CONNECTIVITY_STEPS.indexOf(a.step) - CONNECTIVITY_STEPS.indexOf(b.step));
  return { checkedAt: now(), ok: steps.every((s) => s.status !== "fail"), steps };
}
