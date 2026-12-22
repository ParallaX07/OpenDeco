// Bulk client actions: the single block, rename and add-reservation actions, one after
// another, with all their checks. Each is its own gate job; the next starts only once the
// gate has settled (the post-write lockout is over), so its checks read the Deco itself.
// The batch stops at the first failure, when writes are refused, or when the user asks.
//
// The batch runs here, not in the browser, and every step is saved (app_settings), so
// leaving or reloading the page does not lose what was sent. After a restart nothing more
// is sent: the interrupted batch reads as finished.

import type { BulkBatch, BulkItem, BulkRequest } from "../../../shared/schemas/bulk.ts";
import { bulkBatchSchema } from "../../../shared/schemas/bulk.ts";
import { macKey } from "../../../shared/mac.ts";
import type { Db } from "../../db/client.ts";
import type { Gate } from "../../gate/jobs.ts";
import { log, redact } from "../../log.ts";
import { settingsRepo } from "../../repos/settingsRepo.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { addReservation, blockClient, renameClient, type ActionDeps, type Who } from "./actions.ts";
import { loadClients } from "./clients.ts";

export const BULK_SETTING = "clients.bulk";
const AREA = { block: "clients", rename: "clients", reserve: "reservations" } as const;
// Refusals that mean writes are not taken at all: the client was never tried.
const BLANKET = new Set(["writes_stopped", "area_off", "busy", "read_only", "draining"]);

export type BulkDeps = ActionDeps & { settled?: Gate["settled"] };

// Batches running in this process, by database (the app may be rebuilt per request).
const running = new WeakMap<Db, BulkBatch>();

const save = (db: Db, batch: BulkBatch) => settingsRepo.set(db, BULK_SETTING, batch, Date.now());

export function currentBatch(db: Db): BulkBatch | null {
  const live = running.get(db);
  if (live) return live;
  const stored = bulkBatchSchema.safeParse(settingsRepo.get(db, BULK_SETTING));
  if (!stored.success) return null;
  const batch = stored.data;
  if (batch.state === "finished") return batch;
  // Nobody runs it any more: the panel restarted part-way.
  for (const item of batch.items) {
    if (item.status === "sending") {
      item.status = "unknown";
      item.message = "The panel restarted while this was being sent. Check it on the Deco.";
    } else if (item.status === "pending") item.status = "not_tried";
  }
  batch.state = "finished";
  batch.stopping = false;
  batch.stopReason = "The panel restarted.";
  save(db, batch);
  return batch;
}

export function stopBatch(db: Db): void {
  const batch = running.get(db);
  if (!batch) return;
  batch.stopping = true;
  save(db, batch);
}

export function dismissBatch(db: Db): void {
  if (!running.has(db)) settingsRepo.remove(db, BULK_SETTING);
}

function step(deps: BulkDeps, who: Who, req: BulkRequest, i: number): Promise<Started> {
  if (req.action === "block") return blockClient(deps, who, req.items[i]!);
  if (req.action === "rename") return renameClient(deps, who, req.items[i]!);
  return addReservation(deps, who, req.items[i]!);
}

// Sends one item; returns why the batch must stop, or null to go on.
async function send(
  deps: BulkDeps,
  who: Who,
  req: BulkRequest,
  batch: BulkBatch,
  i: number,
): Promise<string | null> {
  const item = batch.items[i]!;
  const failed = (message: string) => {
    item.status = "failed";
    item.message = message;
    return `${item.label} failed.`;
  };
  item.status = "sending";
  save(deps.db, batch);
  try {
    const started = await step(deps, who, req, i);
    if (!started.ok) {
      if (BLANKET.has(started.reason ?? "")) {
        item.status = "pending";
        return started.error;
      }
      return failed(`Not sent: ${started.error}`);
    }
    item.jobId = started.jobId;
    save(deps.db, batch);
    const job = (await started.finished).at(-1)!;
    if (job.state !== "done") {
      return failed(
        job.state === "restored"
          ? "The Deco did not keep the change; the previous value was restored."
          : (job.error ?? "The write failed."),
      );
    }
    item.status = "done";
    return null;
  } catch (err) {
    log.error("bulk step failed", redact(err));
    if (item.jobId === null) return failed("Not sent: the Deco could not be read.");
    item.status = "unknown";
    item.message = "The panel lost track of this write. Check it on the Deco.";
    return `${item.label} has an unknown result.`;
  }
}

async function run(deps: BulkDeps, who: Who, req: BulkRequest, batch: BulkBatch): Promise<void> {
  let why: string | null = null;
  try {
    for (let i = 0; i < batch.items.length && why === null; i++) {
      // The lockout of the write before (or of anyone else's) must be over.
      await deps.settled?.();
      if (batch.stopping) {
        why = "Stopped at your request.";
        break;
      }
      try {
        deps.gate.preflight?.(AREA[req.action]);
      } catch (err) {
        why = err instanceof Error ? err.message : "Writes are not being taken.";
        break;
      }
      why = await send(deps, who, req, batch, i);
      save(deps.db, batch);
    }
  } finally {
    for (const item of batch.items) {
      if (item.status === "pending") item.status = "not_tried";
    }
    batch.state = "finished";
    batch.stopping = false;
    batch.stopReason = batch.items.some((x) => x.status === "not_tried") ? why : null;
    running.delete(deps.db);
    save(deps.db, batch);
  }
}

export type BulkStart =
  | { ok: true; batch: BulkBatch; finished: Promise<void> }
  | { ok: false; error: string };

export async function startBatch(deps: BulkDeps, who: Who, req: BulkRequest): Promise<BulkStart> {
  const busy = { ok: false, error: "A bulk action is already running." } as const;
  if (running.has(deps.db)) return busy;
  const { clients } = await loadClients(deps.reads);
  // Checked again: another request may have started one during the read.
  if (running.has(deps.db)) return busy;
  const names = new Map(clients.map((c) => [macKey(c.mac), c.name]));
  const batch: BulkBatch = {
    startedAt: Date.now(),
    action: req.action,
    state: "running",
    stopping: false,
    stopReason: null,
    items: req.items.map((x): BulkItem => ({
      mac: x.mac,
      label: names.get(macKey(x.mac)) ?? "Unknown device",
      status: "pending",
      jobId: null,
      message: null,
    })),
  };
  running.set(deps.db, batch);
  save(deps.db, batch);
  const finished = run(deps, who, req, batch).catch((err) =>
    log.error("bulk action failed", redact(err)),
  );
  return { ok: true, batch, finished };
}
