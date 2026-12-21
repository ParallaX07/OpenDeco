// Connection History probe loop: every diagHistoryIntervalMs one light round (a few
// echoes to the Deco, the ISP gateway and the public targets, one DNS lookup) and a
// row in diag_samples. The Deco's own internet status comes from the read cache
// (Reads.peek), so the loop never adds a router read: with no fresh INTERNET_GET the
// Deco columns stay empty. Rounds never overlap (the next is scheduled after one ends)
// and a failing probe or insert is logged, never fatal.

import { isIpv4 } from "../../../shared/probeTarget.ts";
import { ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";
import { internetResultSchema, ipv4ResultSchema } from "../../../shared/schemas/routerReads.ts";
import type { Db } from "../../db/client.ts";
import { limits } from "../../limits.ts";
import { log } from "../../log.ts";
import { diagSamplesRepo, type DiagSample } from "../../repos/diagSamplesRepo.ts";
import type { DiagnosticsProbe, PingStats } from "../connectivity/connectivity.ts";
import type { Reads } from "../reads.ts";
import type { DiagnosticsTargets } from "./diagnostics.ts";

export type HistoryLoopDeps = {
  db: Db;
  probe: DiagnosticsProbe;
  reads: Pick<Reads, "peek">;
  targets: DiagnosticsTargets;
  decoHost?: string;
  now?: () => number;
};

export type HistoryLoop = {
  // One round now (also what the timer runs). Resolves when the row is stored.
  tick(): Promise<void>;
  start(): void;
  stop(): void;
};

type Stat = { ms: number | null; loss: number | null };
const NONE: Stat = { ms: null, loss: null };
const mean = (xs: number[]): number | null =>
  xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

// One or more ping results as a single figure; all unavailable is "not measured".
function fold(results: PingStats[]): Stat {
  const ok = results.filter((r): r is Extract<PingStats, { status: "ok" }> => r.status === "ok");
  if (ok.length === 0) return NONE;
  const rtt = ok.flatMap((r) => (r.received > 0 && r.rttAvgMs !== null ? [r.rttAvgMs] : []));
  return { ms: mean(rtt), loss: mean(ok.map((r) => r.lossPct)) };
}

export function createHistoryLoop(deps: HistoryLoopDeps): HistoryLoop {
  const { db, probe, reads, targets } = deps;
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = true;
  let current: Promise<void> | undefined;
  // Last addresses the Deco reported: the pings carry on while the cache goes stale.
  let decoIp: string | null = deps.decoHost && isIpv4(deps.decoHost) ? deps.decoHost : null;
  let gatewayIp: string | null = null;
  let v6On = false;

  const ping = async (host: string): Promise<PingStats> => {
    try {
      return await probe.pingStats(host, { count: limits.diagHistoryPingCount });
    } catch {
      return { status: "unavailable" };
    }
  };

  async function round(): Promise<void> {
    const ts = now();
    const internetRead = reads.peek("INTERNET_GET");
    const internet =
      internetRead && ts - internetRead.readAt <= limits.diagHistoryDecoMaxAgeMs
        ? internetResultSchema.safeParse(internetRead.value)
        : null;
    const v4 = internet?.success ? internet.data.ipv4 : undefined;
    const ipv4 = ipv4ResultSchema.safeParse(reads.peek("IPV4_GET")?.value);
    const lan = ipv4.success ? ipv4.data.lan?.ip_info?.ip : undefined;
    if (lan && isIpv4(lan)) decoIp = lan;
    const gw = v4?.ip_info?.gateway || (ipv4.success ? ipv4.data.wan?.ip_info?.gateway : undefined);
    if (gw && isIpv4(gw)) gatewayIp = gw;
    const v6 = ipv6ReadSchema.safeParse(reads.peek("IPV6_GET")?.value);
    if (v6.success) v6On = v6.data.enable_ipv6;

    const [deco, gateway, pub4, pub6, dns] = await Promise.all([
      decoIp ? ping(decoIp).then((r) => fold([r])) : NONE,
      gatewayIp ? ping(gatewayIp).then((r) => fold([r])) : NONE,
      Promise.all(targets.publicV4.map(ping)).then(fold),
      v6On ? Promise.all(targets.publicV6.map(ping)).then(fold) : NONE,
      probe.lookup(targets.dnsName).then(
        (r): Stat =>
          r.status === "ok"
            ? { ms: r.ms, loss: 0 }
            : r.status === "fail"
              ? { ms: null, loss: 100 }
              : NONE,
        () => NONE,
      ),
    ]);

    const row: DiagSample = {
      ts,
      inetStatus: v4?.inet_status ?? null,
      dialStatus: v4?.dial_status ?? null,
      linkStatus: internet?.success ? (internet.data.link_status ?? null) : null,
      decoMs: deco.ms,
      decoLoss: deco.loss,
      gatewayMs: gateway.ms,
      gatewayLoss: gateway.loss,
      dnsMs: dns.ms,
      dnsLoss: dns.loss,
      v4Ms: pub4.ms,
      v4Loss: pub4.loss,
      v6Ms: pub6.ms,
      v6Loss: pub6.loss,
    };
    diagSamplesRepo.insert(db, row);
  }

  function tick(): Promise<void> {
    // Never overlaps: a caller during a round joins it.
    if (running && current) return current;
    running = true;
    current = round()
      .catch((err) => log.warn("connection history round failed", err))
      .finally(() => {
        running = false;
      });
    return current;
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick().finally(schedule);
    }, limits.diagHistoryIntervalMs);
    timer.unref?.();
  }

  return {
    tick,
    start() {
      if (!stopped) return;
      stopped = false;
      void tick().finally(schedule);
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
