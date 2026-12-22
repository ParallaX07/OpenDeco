import { z } from "zod";
import { connectivityResultSchema } from "./connectivity.ts";

// queued -> snapshotting -> sending -> router_busy -> verifying
// -> done | restored | failed. The one definition: db/schema.ts imports it.
export const WRITE_JOB_STATES = [
  "queued",
  "snapshotting",
  "sending",
  "router_busy",
  "verifying",
  "done",
  "restored",
  "failed",
] as const;
export type WriteJobState = (typeof WRITE_JOB_STATES)[number];

// Apply-with-rollback (registry `rollback` writes): after the job is done the
// change waits for Keep Changes. pending -> kept | reverted | revert_failed |
// expired. `reverted` means the restore was sent as its own job (restoreJobId).
export const ROLLBACK_STATES = ["pending", "kept", "reverted", "revert_failed", "expired"] as const;
export const rollbackViewSchema = z.object({
  state: z.enum(ROLLBACK_STATES),
  // UTC epoch ms the change is reverted if nobody answers. Null while the
  // panel still waits for the Deco (post-write lockout): the countdown has not started.
  deadline: z.number().int().nullable(),
  // Why it was reverted/expired: user | timeout | check_failed | boot | partial (a
  // request failed part-way, so the whole change was undone) | verify_failed (every
  // request went through but the read-back did not match: undone, then writes stopped) |
  // unverified (no read-back, or a mismatch found after a restart: undone, then writes stopped) |
  // stale.
  reason: z.string().nullable(),
  restoreJobId: z.number().int().nullable(),
  // UTC epoch ms before which Keep is refused (a LAN IP / DHCP change the Deco may still be
  // applying), or null. The toast shows a countdown instead of the Keep button.
  keepNotBefore: z.number().int().nullable(),
  check: connectivityResultSchema.nullable(),
  // The word Revert needs, or null. Set when reverting would turn IPv6 back on:
  // no automatic path does that, so the user types it after the outage warning.
  revertConfirm: z.string().nullable(),
  // No timer or failed check can undo this one (it would turn QoS back on).
  noAutoRevert: z.boolean().optional(),
});
export type RollbackView = z.infer<typeof rollbackViewSchema>;

// POST /api/jobs/:id/revert. `confirm` only when the job's revertConfirm is set.
export const revertRequestSchema = z.object({ confirm: z.string().optional() });

// GET /api/jobs/:id: what the UI polls for the live write status. It never
// carries the request or restore bodies (they can hold secrets).
export const jobViewSchema = z.object({
  id: z.number().int(),
  area: z.string(),
  name: z.string(),
  state: z.enum(WRITE_JOB_STATES),
  disruptive: z.boolean(),
  // Changed-field paths the job verifies.
  paths: z.array(z.string()),
  // UTC epoch ms the post-write lockout ends (the countdown), while router_busy.
  busyUntil: z.number().int().nullable(),
  error: z.string().nullable(),
  // Null for a write that is not watched.
  rollback: rollbackViewSchema.nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type JobView = z.infer<typeof jobViewSchema>;

// GET /api/audit: newest first, changed fields only, secret keys masked.
export const auditRowSchema = z.object({
  id: z.number().int(),
  jobId: z.number().int().nullable(),
  area: z.string().nullable(),
  name: z.string().nullable(),
  opcode: z.number().int(),
  before: z.unknown(),
  after: z.unknown(),
  result: z.string(),
  at: z.number().int(),
});
export const auditListSchema = z.object({ rows: z.array(auditRowSchema) });
export type AuditRow = z.infer<typeof auditRowSchema>;
