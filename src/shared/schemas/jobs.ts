import { z } from "zod";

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
