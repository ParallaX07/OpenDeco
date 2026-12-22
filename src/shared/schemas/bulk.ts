// Bulk client actions (block, rename, reserve): the single actions run one after another by
// the panel server, each its own gate job with its own checks. No router body of their own.

import { z } from "zod";
import { BULK_CLIENT_MAX } from "../cadence.ts";
import { ipv4ToInt } from "../ipv4.ts";
import { macKey } from "../mac.ts";
import { clientNameSchema } from "./clients.ts";

export const bulkActionSchema = z.enum(["block", "rename", "reserve"]);
export type BulkAction = z.infer<typeof bulkActionSchema>;

const mac = z.string().min(1).max(32);
export const bulkRenameItemSchema = z.object({ mac, name: clientNameSchema });
export const bulkReserveItemSchema = z.object({
  mac,
  ip: z.string().refine((v) => ipv4ToInt(v) !== null, "Enter a valid IPv4 address"),
});

const items = <T extends z.ZodType<{ mac: string }>>(item: T) =>
  z
    .array(item)
    .min(1, "Select a client")
    .max(BULK_CLIENT_MAX, `Select at most ${BULK_CLIENT_MAX} clients at a time`)
    .refine(
      (v) => new Set(v.map((i) => macKey(i.mac))).size === v.length,
      "A client is listed twice",
    );

export const bulkRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("block"), items: items(z.object({ mac })) }),
  z.object({ action: z.literal("rename"), items: items(bulkRenameItemSchema) }),
  z.object({ action: z.literal("reserve"), items: items(bulkReserveItemSchema) }),
]);
export type BulkRequest = z.infer<typeof bulkRequestSchema>;

export const bulkItemSchema = z.object({
  mac: z.string(),
  // The client's name when the batch started.
  label: z.string(),
  // unknown: sent (or being sent) when the panel lost track of it.
  status: z.enum(["pending", "sending", "done", "failed", "not_tried", "unknown"]),
  jobId: z.number().int().nullable(),
  // Why it failed or is unknown.
  message: z.string().nullable(),
});
export type BulkItem = z.infer<typeof bulkItemSchema>;

export const bulkBatchSchema = z.object({
  // UTC epoch ms the batch started.
  startedAt: z.number().int(),
  action: bulkActionSchema,
  state: z.enum(["running", "finished"]),
  // The user asked to stop: the write in flight still finishes.
  stopping: z.boolean(),
  // Why items were left untried.
  stopReason: z.string().nullable(),
  items: z.array(bulkItemSchema),
});
export type BulkBatch = z.infer<typeof bulkBatchSchema>;

export const bulkViewSchema = z.object({ batch: bulkBatchSchema.nullable() });
export type BulkView = z.infer<typeof bulkViewSchema>;
