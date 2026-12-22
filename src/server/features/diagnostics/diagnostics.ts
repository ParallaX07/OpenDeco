// Network Diagnostics: the check runner. Gathers the Deco's existing m4-read
// reads (through the read layer, at the normal poll limits: no new opcode, no
// write) and the panel host's probes into one evidence list, then draws the
// verdict from the decision table. Runs are serialized: a second caller joins
// the run in flight, and a new run waits diagMinRunGapMs after the last.
// docs/protocol/diagnostics.md 5 and 6.

import type { z } from "zod";
import { isIpv4 } from "../../../shared/probeTarget.ts";
import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import {
  clientDiagnosisSchema,
  type ClientDiagnosis,
  type DiagnosticsResult,
} from "../../../shared/schemas/diagnostics.ts";
import { ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";
import {
  deviceSignalLevelListResultSchema,
  internetResultSchema,
  ipv4ResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import { wanPortReadSchema } from "../../../shared/schemas/wanPort.ts";
import type { HostNet } from "../../gate/lanBody.ts";
import { limits } from "../../limits.ts";
import { log } from "../../log.ts";
import { nodeName } from "../decode.ts";
import { loadClients } from "../clients/clients.ts";
import type {
  DiagnosticsProbe,
  DnsLookup,
  PingStats,
  TracepathResult,
} from "../connectivity/connectivity.ts";
import { readMeta, tryGet, type ReadResult, type Reads } from "../reads.ts";
import type { OnuEvidence } from "./onu/service.ts";
import { diagnoseClient, type ClientNodeFacts } from "./clientDiagnosis.ts";
import { decide } from "./decisionTable.ts";
import {
  backhaulOf,
  buildChecks,
  type HostFacts,
  type PingFact,
  type RouterFacts,
} from "./evidence.ts";

export type DiagnosticsTargets = {
  publicV4: readonly string[];
  publicV6: readonly string[];
  dnsName: string;
};

export type DiagnosticsDeps = {
  reads: Reads;
  probe: DiagnosticsProbe;
  hostNets: () => HostNet[];
  targets: DiagnosticsTargets;
  // The Deco's address when its own reads cannot say (DECO_HOST).
  decoHost?: string;
  // Optional evidence for the ONU / fibre layer: a recent ONU reading, when one exists. Read
  // only; a diagnostics run never contacts the ONU.
  onu?: { evidence(): OnuEvidence | null };
  now?: () => number;
};

// Another run began too recently; try again at `retryAt`.
export class DiagnosticsTooSoonError extends Error {
  override name = "DiagnosticsTooSoonError";
  readonly retryAt: number;
  constructor(retryAt: number) {
    super("a diagnostics run finished a moment ago");
    this.retryAt = retryAt;
  }
}

export type Diagnostics = {
  run(): Promise<DiagnosticsResult>;
  // null: no such client.
  clientDiagnosis(mac: string): Promise<ClientDiagnosis | null>;
};

const UNAVAILABLE_PING: PingStats = { status: "unavailable" };
const UNAVAILABLE_TRACE: TracepathResult = { status: "unavailable" };
const UNAVAILABLE_DNS: DnsLookup = { status: "unavailable" };

// A probe that throws is a probe that could not run, never a failed link.
const safe = <T>(p: Promise<T>, fallback: T): Promise<T> =>
  p.catch((err) => {
    log.warn("diagnostics probe failed", err instanceof Error ? err.name : "error");
    return fallback;
  });

async function readParsed<S extends z.ZodType>(
  reads: Reads,
  name: string,
  schema: S,
  // Read during this run (`since`), or `cached`: take what is there, ask the Deco nothing.
  opts: { since?: number; cached?: boolean; existingLinkOnly?: boolean } = {},
): Promise<{ value: z.infer<S> | null; read: ReadResult | null }> {
  try {
    const read = opts.cached ? reads.peek(name) : await tryGet(reads, name, opts);
    if (!read) return { value: null, read: null };
    const parsed = schema.safeParse(read.value);
    return { value: parsed.success ? parsed.data : null, read };
  } catch (err) {
    log.warn(`diagnostics read ${name} failed`, err instanceof Error ? err.name : "error");
    return { value: null, read: null };
  }
}

// Read while this run was going: anything older is shown, never judged.
const readInRun = (r: ReadResult | null, since: number) =>
  r !== null && !r.stale && r.readAt >= since;

// A run asks the Deco again. INTERNET_GET goes first: when that one gets no answer the
// others are not tried (no queue of timeouts or new logins at a Deco that isn't there). The
// others only use the link it left: one that drops in between is not logged in to again.
async function gatherRouter(reads: Reads, since: number) {
  const internet = await readParsed(reads, "INTERNET_GET", internetResultSchema, { since });
  const rest = readInRun(internet.read, since)
    ? { since, existingLinkOnly: true }
    : { cached: true };
  const [ipv4, ipv6, devices, signals, wanPort] = await Promise.all([
    readParsed(reads, "IPV4_GET", ipv4ResultSchema, rest),
    readParsed(reads, "IPV6_GET", ipv6ReadSchema, rest),
    readParsed(reads, "DEVICE_LIST_GET", deviceListResultSchema, rest),
    readParsed(reads, "DEVICE_SIGNAL_LEVEL_LIST_GET", deviceSignalLevelListResultSchema, rest),
    readParsed(reads, "FIXED_WAN_PORT_GET", wanPortReadSchema, rest),
  ]);
  const all = { internet, ipv4, ipv6, devices, signals, wanPort };
  const present = Object.values(all).flatMap((r) => (r.read ? [r.read] : []));
  const old = present.filter((r) => !readInRun(r, since));
  const link: RouterFacts["link"] =
    old.length < present.length ? "fresh" : present.length > 0 ? "stale" : "down";
  // `current`: only what was read in this run. Otherwise everything, cached included.
  const pick = <T>(r: { value: T; read: ReadResult | null }, current: boolean): T | null =>
    !current || readInRun(r.read, since) ? r.value : null;
  const factsOf = (current: boolean): RouterFacts => ({
    internet: pick(internet, current),
    ipv4: pick(ipv4, current),
    ipv6: pick(ipv6, current),
    devices: pick(devices, current),
    signals: pick(signals, current),
    wanPort: pick(wanPort, current),
    link,
  });
  const facts = factsOf(true);
  if (old.length > 0) {
    facts.older = {
      facts: factsOf(false),
      ageMs: since - Math.min(...old.map((r) => r.readAt)),
    };
  }
  const meta =
    present.length > 0 ? { readAt: readMeta(present).readAt, stale: old.length > 0 } : null;
  // Ping targets may come from an older read: the answer to the ping is current either way.
  return { facts, addresses: factsOf(false), meta };
}

export function createDiagnostics(deps: DiagnosticsDeps): Diagnostics {
  const { reads, probe, targets } = deps;
  const now = deps.now ?? Date.now;
  let inflight: Promise<DiagnosticsResult> | undefined;
  let lastFinished: number | undefined;

  const pingOf = async (target: string): Promise<PingFact> => ({
    target,
    stats: await safe(probe.pingStats(target), UNAVAILABLE_PING),
  });
  const ping = (target: string | null) => (target ? pingOf(target) : Promise.resolve(null));

  async function doRun(): Promise<DiagnosticsResult> {
    const startedAt = now();
    const { facts: router, addresses, meta } = await gatherRouter(reads, startedAt);

    const lan = addresses.ipv4?.lan?.ip_info?.ip;
    const decoIp =
      lan && isIpv4(lan) ? lan : deps.decoHost && isIpv4(deps.decoHost) ? deps.decoHost : null;
    const gw = addresses.internet?.ipv4?.ip_info?.gateway || addresses.ipv4?.wan?.ip_info?.gateway;
    const gatewayIp = gw && isIpv4(gw) ? gw : null;
    const dns1 = addresses.internet?.ipv4?.ip_info?.dns1;
    const ispDns = dns1 && isIpv4(dns1) ? dns1 : null;
    const directDns = targets.publicV4[0] ?? null;
    const traceTarget = targets.publicV4[0] ?? null;

    const [decoPing, gatewayPing, publicV4, publicV6, trace, dnsDeco, dnsDirect, dnsIsp, icmp] =
      await Promise.all([
        ping(decoIp),
        ping(gatewayIp),
        Promise.all(targets.publicV4.map(pingOf)),
        Promise.all(targets.publicV6.map(pingOf)),
        traceTarget
          ? safe(probe.tracepath(traceTarget), UNAVAILABLE_TRACE).then((result) => ({
              target: traceTarget,
              result,
            }))
          : Promise.resolve(null),
        decoIp
          ? safe(probe.lookup(targets.dnsName, decoIp), UNAVAILABLE_DNS)
          : Promise.resolve(null),
        directDns
          ? safe(probe.lookup(targets.dnsName, directDns), UNAVAILABLE_DNS).then((result) => ({
              server: directDns,
              result,
            }))
          : Promise.resolve(null),
        ispDns
          ? safe(probe.lookup(targets.dnsName, ispDns), UNAVAILABLE_DNS).then((result) => ({
              server: ispDns,
              result,
            }))
          : Promise.resolve(null),
        safe(probe.icmpMode(), "unavailable" as const),
      ]);

    // Path MTU: a don't-fragment echo the size of the WAN MTU to a target that answered.
    const reachable = publicV4.find((p) => p.stats?.status === "ok" && p.stats.received > 0);
    const wanMtu = addresses.ipv4?.wan?.mtu_size ?? limits.diagDefaultWanMtu;
    const payload = wanMtu - limits.diagIpv4HeaderBytes;
    const pmtu = reachable
      ? {
          target: reachable.target,
          payload,
          stats: await safe(
            probe.pingStats(reachable.target, { count: 1, payload, dontFragment: true }),
            UNAVAILABLE_PING,
          ),
        }
      : null;

    const host: HostFacts = {
      nets: safeNets(deps.hostNets),
      decoIp,
      decoPing,
      gatewayPing,
      publicV4,
      publicV6,
      trace,
      pmtu,
      dns: { name: targets.dnsName, deco: dnsDeco, direct: dnsDirect, isp: dnsIsp },
    };

    const checks = buildChecks({ router, host, onu: deps.onu?.evidence() ?? null });
    const finishedAt = now();
    lastFinished = finishedAt;
    return {
      startedAt,
      finishedAt,
      icmp,
      routerReadAt: meta?.readAt ?? null,
      routerStale: meta?.stale ?? false,
      checks,
      verdict: decide(checks),
    };
  }

  return {
    run() {
      if (inflight) return inflight;
      if (lastFinished !== undefined && now() - lastFinished < limits.diagMinRunGapMs) {
        return Promise.reject(new DiagnosticsTooSoonError(lastFinished + limits.diagMinRunGapMs));
      }
      const p = doRun().finally(() => {
        inflight = undefined;
      });
      inflight = p;
      return p;
    },

    async clientDiagnosis(mac) {
      const { clients, readAt, stale } = await loadClients(reads);
      const client = clients.find((c) => c.mac.toLowerCase() === mac.toLowerCase());
      if (!client) return null;
      let node: ClientNodeFacts | null = null;
      if (client.nodeId) {
        const [devices, signals] = await Promise.all([
          readParsed(reads, "DEVICE_LIST_GET", deviceListResultSchema),
          readParsed(reads, "DEVICE_SIGNAL_LEVEL_LIST_GET", deviceSignalLevelListResultSchema),
        ]);
        const d = devices.value?.device_list.find((x) => x.device_id === client.nodeId);
        if (d) {
          const bh = d.role === "master" ? null : backhaulOf(d, signals.value);
          node = {
            name: nodeName(d.nickname) || client.nodeName || "this Deco",
            backhaul: bh?.type ? { type: bh.type, level: bh.level } : null,
          };
        }
      }
      return clientDiagnosisSchema.parse({
        mac: client.mac,
        ...diagnoseClient(client, node),
        readAt,
        stale,
      });
    },
  };
}

function safeNets(read: () => HostNet[]): HostNet[] {
  try {
    return read();
  } catch {
    return [];
  }
}
