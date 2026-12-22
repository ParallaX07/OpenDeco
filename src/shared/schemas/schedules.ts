// Panel-side schedules: the panel server (never the Deco) sends one of a closed
// list of already verified changes at a set time, in the panel host's own zone.

import { z } from "zod";

// The closed list. Adding one needs every body it can send to be m4-verified, no
// typed word and no rollback watch (features/schedules/actions.test.ts).
export const SCHEDULE_ACTIONS = ["guest_on", "guest_off", "block", "unblock"] as const;
export type ScheduleAction = (typeof SCHEDULE_ACTIONS)[number];

export const SCHEDULE_ACTION_LABELS: Record<ScheduleAction, string> = {
  guest_on: "Turn Guest Network on",
  guest_off: "Turn Guest Network off",
  block: "Block a client",
  unblock: "Unblock a client",
};

// Why a scheduled "Guest Network on" is refused.
export const GUEST_UNSAFE_REASON =
  "The Guest Network must use Security WPA2 with Allow Local Access off. Change that in More, Guest Network.";

// The DECO_WRITES area each one needs.
export const SCHEDULE_AREAS: Record<ScheduleAction, "wifi" | "clients"> = {
  guest_on: "wifi",
  guest_off: "wifi",
  block: "clients",
  unblock: "clients",
};

export const needsClient = (a: ScheduleAction) => SCHEDULE_AREAS[a] === "clients";

export const RUN_STATUSES = [
  "pending",
  "sending",
  "done",
  "already_so",
  "skipped",
  "missed",
  "failed",
  "unknown",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

// Days are 0 = Monday, as in shared/schemas/nodes.ts WEEKDAYS.
const days = z
  .array(z.number().int().min(0).max(6))
  .min(1, "Pick at least one day")
  .max(7)
  .refine((d) => new Set(d).size === d.length, "A day is listed twice");

export const scheduleSaveSchema = z.strictObject({
  action: z.enum(SCHEDULE_ACTIONS),
  // The client to block or unblock. Left out on an edit: the one already chosen.
  mac: z.string().min(1).max(32).optional(),
  days,
  // Minutes after midnight in the panel host's zone.
  time: z.number().int().min(0).max(1439),
});
export type ScheduleSave = z.infer<typeof scheduleSaveSchema>;

export const scheduleEnabledSchema = z.strictObject({ enabled: z.boolean() });

export const scheduleRunSchema = z.object({
  id: z.number().int(),
  scheduleId: z.number().int(),
  action: z.enum(SCHEDULE_ACTIONS),
  targetName: z.string().nullable(),
  dueAt: z.number().int(),
  status: z.enum(RUN_STATUSES),
  detail: z.string().nullable(),
});
export type ScheduleRunView = z.infer<typeof scheduleRunSchema>;

export const scheduleViewSchema = z.object({
  id: z.number().int(),
  action: z.enum(SCHEDULE_ACTIONS),
  targetName: z.string().nullable(),
  days,
  time: z.number().int(),
  zone: z.string(),
  enabled: z.boolean(),
  // Whether its DECO_WRITES area is on.
  areaOn: z.boolean(),
  // Whether a block's creating device is known, and so never blocked by it.
  creatorKnown: z.boolean(),
  nextRunAt: z.number().int().nullable(),
  pausedReason: z.string().nullable(),
  lastRun: scheduleRunSchema.nullable(),
});
export type ScheduleView = z.infer<typeof scheduleViewSchema>;

export const schedulesViewSchema = z.object({
  // The panel host's zone now: new and edited schedules use it.
  zone: z.string(),
  areas: z.object({ wifi: z.boolean(), clients: z.boolean() }),
  max: z.number().int(),
  graceMinutes: z.number(),
  schedules: z.array(scheduleViewSchema),
  runs: z.array(scheduleRunSchema),
  // Stored rows that can't be read: paused, and only good for deleting.
  broken: z.array(z.object({ id: z.number().int(), reason: z.string() })),
});
export type SchedulesView = z.infer<typeof schedulesViewSchema>;
