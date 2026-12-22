import { z } from "zod";
import { readMetaSchema } from "./clients.ts";
import { writableSchema } from "./nat.ts";

// Deco nodes: Location, reboot, Reboot Schedule (docs/protocol/nodes.md) and LED Control
// (docs/protocol/led.md). Router times are minutes after midnight in the router's own zone.

// The app's presets the panel offers. Not offered: garden, garage, front_door, back_yard (the
// app only sends those plain on some components; not tested on the M4).
export const LOCATION_PRESETS = [
  "bedroom",
  "hallway",
  "kitchen",
  "living_room",
  "master_bedroom",
  "office",
  "study",
  "basement",
  "family_room",
  "study_room",
] as const;
export const CUSTOM_LOCATION = "custom";
export const CUSTOM_LOCATION_MAX = 64; // characters, not bytes (the app's limit)

export const customNameSchema = z
  .string()
  .trim()
  .min(1, "Type a name")
  .refine((v) => Array.from(v).length <= CUSTOM_LOCATION_MAX, "Use 64 characters or fewer")
  // eslint-disable-next-line no-control-regex -- refusing them is the point
  .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), "Use printable characters only");

// "master_bedroom" -> "Master Bedroom".
export const locationLabel = (key: string): string =>
  key
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

// The Location form; `name` counts only for "custom".
export const locationFormSchema = z
  .object({ location: z.enum([...LOCATION_PRESETS, CUSTOM_LOCATION]), name: z.string() })
  .superRefine((v, ctx) => {
    if (v.location !== CUSTOM_LOCATION) return;
    const r = customNameSchema.safeParse(v.name);
    if (!r.success) {
      ctx.addIssue({ code: "custom", path: ["name"], message: r.error.issues[0]!.message });
    }
  });
export type LocationForm = z.infer<typeof locationFormSchema>;

export const locationRequestSchema = z.discriminatedUnion("location", [
  z.object({ id: z.string().min(1), location: z.enum(LOCATION_PRESETS) }),
  z.object({
    id: z.string().min(1),
    location: z.literal(CUSTOM_LOCATION),
    name: customNameSchema,
  }),
]);
export type LocationRequest = z.infer<typeof locationRequestSchema>;

export const REBOOT_CONFIRM = "reboot";
export const MAIN_REBOOT_REASON =
  "Not available yet: the panel cannot hold other changes until the main Deco is seen back. Use the Deco app.";
// Starts the note of a satellite reboot that was never seen to happen.
export const REBOOT_UNPROVEN = "unproven: ";
export const rebootRequestSchema = z.object({
  // One Deco, or every connected one (Reboot Network).
  ids: z.array(z.string().min(1)).min(1),
  confirm: z.string(),
});
export type RebootRequest = z.infer<typeof rebootRequestSchema>;

export const nodeDetailSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(["main", "satellite"]),
  model: z.string().nullable(),
  firmware: z.string().nullable(),
  mac: z.string().nullable(),
  ip: z.string().nullable(),
  online: z.boolean(),
  // The Deco's own `nickname`: a preset key, or "custom".
  location: z.string(),
});
export type NodeDetail = z.infer<typeof nodeDetailSchema>;

export const nodesViewSchema = readMetaSchema.extend({
  nodes: z.array(nodeDetailSchema),
  // Location.
  writable: writableSchema,
  reboot: writableSchema,
});
export type NodesView = z.infer<typeof nodesViewSchema>;

// AUTO_LED_GET (0x401A).
export const ledReadSchema = z.looseObject({
  enable: z.boolean(),
  enable_night_mode: z.boolean(),
  time_begin: z.coerce.number().int(),
  time_end: z.coerce.number().int(),
});

export const LED_MODES = ["on", "off", "scheduled"] as const;
export type LedMode = (typeof LED_MODES)[number];
export const LED_MODE_LABELS: Record<LedMode, string> = {
  on: "Always On",
  off: "Always Off",
  scheduled: "Scheduled Off",
};
export const ledViewSchema = readMetaSchema.extend({
  mode: z.enum(LED_MODES),
  timeBegin: z.number().int(),
  timeEnd: z.number().int(),
  // Which other modes the panel may send now.
  allowed: z.record(z.enum(LED_MODES), z.boolean()),
  writable: writableSchema,
});
export type LedView = z.infer<typeof ledViewSchema>;
export const ledSaveRequestSchema = z.object({ mode: z.enum(LED_MODES) });
export type LedSaveRequest = z.infer<typeof ledSaveRequestSchema>;

// REBOOT_SCHEDULE_GET (0x42E0). The M4 omits `day` in every_day mode. Day 0 is Monday.
export const SCHEDULE_MODES = ["every_day", "every_week"] as const;
export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;
export const rebootScheduleReadSchema = z.looseObject({
  enable: z.boolean(),
  setting: z.looseObject({
    mode: z.enum(SCHEDULE_MODES),
    time: z.coerce.number().int().min(0).max(1439),
    day: z.coerce.number().int().min(0).max(6).optional(),
  }),
});
export const scheduleFieldsSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(SCHEDULE_MODES),
  day: z.number().int().min(0).max(6),
  time: z.number().int().min(0).max(1439),
});
export type ScheduleFields = z.infer<typeof scheduleFieldsSchema>;
export const rebootScheduleViewSchema = readMetaSchema.extend({
  ...scheduleFieldsSchema.shape,
  writable: writableSchema,
});
export type RebootScheduleView = z.infer<typeof rebootScheduleViewSchema>;
export const scheduleSaveRequestSchema = z.object({
  settings: scheduleFieldsSchema,
  confirm: z.string(),
});
export type ScheduleSaveRequest = z.infer<typeof scheduleSaveRequestSchema>;

// 180 -> "03:00".
export const minutesToTime = (m: number): string =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const timeToMinutes = (v: string): number | null => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
