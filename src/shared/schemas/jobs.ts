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
  // Why it was reverted/expired: user | timeout | check_failed | boot | stale.
  reason: z.string().nullable(),
  restoreJobId: z.number().int().nullable(),
  check: connectivityResultSchema.nullable(),
});
export type RollbackView = z.infer<typeof rollbackViewSchema>;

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
