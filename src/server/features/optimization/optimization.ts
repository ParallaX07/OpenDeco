// Network Optimization: the scan and Optimize (docs/protocol/optimization.md). The scan is an
// action on the Deco that answers with its result: it is only sent for an explicit user request,
// one at a time, never in a poll or snapshot, and never retried. Optimize is a gate job.

import { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import {
  bandChannels,
  scanResultSchema,
  type OptimizationView,
  type ScanResult,
} from "../../../shared/schemas/optimization.ts";
import type { Db } from "../../db/client.ts";
import { RouterBusyError } from "../../deco/cachedPort.ts";
import { PortRefusedError, type RouterPort } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { failedBeforeSending, SessionUnavailableError } from "../../deco/session.ts";
import type { Gate } from "../../gate/jobs.ts";
import { optimizationStore, scanFresh, scanGuard } from "../../gate/optimizationStore.ts";
import { limits } from "../../limits.ts";
import { log } from "../../log.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { fromGate, preflight, start, writeState } from "../lan/common.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";

export type Deps = {
  db: Db;
  reads: Reads;
  port: RouterPort;
  gate: Pick<Gate, "submit" | "preflight" | "busy">;
  now: () => number;
};

const SCAN = "NETWORK_OPTIMIZATION_SCAN";

// The scan certainly never left the panel.
export const scanNotSent = (err: unknown): boolean =>
  err instanceof PortRefusedError || err instanceof RouterBusyError || failedBeforeSending(err);

export class ScanRefusedError extends Error {
  override name = "ScanRefusedError";
  readonly reason: "scanning" | "too_soon" | "busy";
  constructor(reason: ScanRefusedError["reason"], message: string) {
    super(message);
    this.reason = reason;
  }
}

// Sends one scan and stores its answer. Only an attempt that may have reached the Deco counts:
// one refused before sending keeps the last answer and starts no gap.
export async function runScan(
  deps: Pick<Deps, "db" | "port" | "now">,
  opts: { onReply?: (reply: unknown) => void } = {},
): Promise<ScanResult> {
  const { db, port, now } = deps;
  if (scanGuard.running(db)) throw new ScanRefusedError("scanning", "a scan is already running");
  const previous = optimizationStore.scan(db);
  const last = previous?.attemptedAt;
  if (last !== undefined && now() - last < limits.optimizationScanMinGapMs) {
    const wait = Math.ceil((last + limits.optimizationScanMinGapMs - now()) / 1000);
    throw new ScanRefusedError("too_soon", `a scan ran just now: try again in ${wait} s`);
  }
  scanGuard.begin(db);
  let holdUntil = 0;
  try {
    // Recorded before sending (a crash still counts); an older answer never outlives a newer
    // attempt.
    const attemptedAt = now();
    optimizationStore.setScan(db, { attemptedAt, answer: null }, attemptedAt);
    let reply: unknown;
    try {
      reply = await port.read(SCAN);
    } catch (err) {
      if (scanNotSent(err)) {
        optimizationStore.setScan(db, previous ?? { attemptedAt: 0, answer: null }, now());
        // A refusal is an answer. Matched by name: only session.ts may import the transport.
      } else if (!(err instanceof Error && err.name === "RouterRejectedError")) {
        holdUntil = now() + limits.optimizationScanHoldMs;
      }
      throw err;
    }
    opts.onReply?.(reply);
    const result = scanResultSchema.parse(reply);
    const at = now();
    optimizationStore.setScan(db, { attemptedAt, answer: { at, result } }, at);
    return result;
  } finally {
    scanGuard.end(db, holdUntil);
  }
}

const provenScan = () => {
  const grade = getEntry(SCAN)?.grade;
  return grade === "m4-read" || grade === "m4-verified";
};

export async function loadOptimization(deps: Deps): Promise<OptimizationView> {
  const r = await deps.reads.get("WIRELESS_GET");
  const answer = optimizationStore.scan(deps.db)?.answer ?? null;
  return {
    ...readMeta([r]),
    scannable: provenScan() ? { ok: true, reason: null } : { ok: false, reason: NOT_VERIFIED_HINT },
    writable: writeState("NETWORK_OPTIMIZATION_OPTIMIZE"),
    bands: bandChannels(r.value),
    scanning: scanGuard.running(deps.db),
    scan: answer && {
      at: answer.at,
      needOptimize: answer.result.need_optimize,
      optimizeTime: answer.result.optimize_time ?? null,
      fresh: scanFresh(answer, deps.now()),
    },
    result: optimizationStore.result(deps.db) ?? null,
  };
}

export type Scanned = { ok: true; needOptimize: boolean } | Extract<Started, { ok: false }>;

export async function scan(deps: Deps): Promise<Scanned> {
  // Area off or writes stopped: nothing is sent to the Deco.
  try {
    deps.gate.preflight("optimization");
  } catch (err) {
    return fromGate(err) as Scanned;
  }
  if (!provenScan()) {
    return refuse(
      "conflict",
      `${NOT_VERIFIED_HINT}: the panel does not scan until it has been verified on this Deco.`,
      "unverified",
    ) as Scanned;
  }
  // A second scan is told "scanning" (by runScan), not the gate's reason.
  const busy = scanGuard.running(deps.db) ? null : deps.gate.busy();
  if (busy) return refuse("conflict", busy, "busy") as Scanned;
  try {
    const result = await runScan(deps);
    return { ok: true, needOptimize: result.need_optimize };
  } catch (err) {
    if (err instanceof ScanRefusedError) {
      return refuse("conflict", err.message, err.reason) as Scanned;
    }
    if (err instanceof RouterBusyError) {
      return refuse("conflict", "the Deco is busy after a change; try again", "busy") as Scanned;
    }
    if (err instanceof SessionUnavailableError) {
      return refuse("conflict", err.message, err.state) as Scanned;
    }
    log.warn("the Wi-Fi scan failed", err instanceof Error ? err.name : "error");
    return refuse("conflict", "the scan did not answer; try again later", "scan_failed") as Scanned;
  }
}

// Optimize is m4-verified only with a wired satellite backhaul (docs/capabilities.md, job 91): a
// channel move under a Wi-Fi backhaul is untested. Why a Deco list does not allow it, or null.
export function backhaulRefusal(value: unknown): string | null {
  const list = deviceListResultSchema.safeParse(value);
  const nodes = list.success ? list.data.device_list : [];
  const wired =
    nodes.filter((d) => d.role === "master").length === 1 &&
    nodes.every(
      (d) =>
        d.role === "master" ||
        (d.group_status === "connected" && d.connection_type?.includes("wired")),
    );
  return wired ? null : "Optimize is only verified with wired satellites on this Deco";
}

// Judged on a read made for this request, never a cached one, so a refusal starts no job. The
// gate judges its own fresh read again before it sends.
async function backhaulProblem(reads: Reads): Promise<string | null> {
  reads.invalidate("DEVICE_LIST_GET");
  const r = await tryGet(reads, "DEVICE_LIST_GET");
  if (!r || r.stale) return "Could not read the Deco list just now; try again shortly";
  return backhaulRefusal(r.value);
}

export async function optimize(deps: Deps, confirm: string): Promise<Started> {
  const off = preflight(deps, "optimization");
  if (off) return off;
  const why = await backhaulProblem(deps.reads);
  if (why) return refuse("conflict", why, "backhaul");
  return start(
    deps,
    {
      area: "optimization",
      write: "NETWORK_OPTIMIZATION_OPTIMIZE",
      read: "WIRELESS_GET",
      // The app sends no body (registry `noBody`); nothing here goes on the wire.
      body: { operation: "", params: {} },
      paths: [],
      confirm,
      precondition: { read: "DEVICE_LIST_GET", check: backhaulRefusal },
    },
    ["WIRELESS_GET", "DEVICE_LIST_GET"],
  );
}
