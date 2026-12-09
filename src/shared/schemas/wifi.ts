import { z } from "zod";

// Wi-Fi: main network, Guest Network and the extras (Fast Roaming, Beamforming,
// Wi-Fi schedule). Wire shapes and sources: docs/protocol/wifi.md. Router bodies
// parse loose (unknown keys survive). Passwords never appear in a view: only
// the reveal endpoint returns them.

// Typed confirmation word: WIRELESS_SET (main network) and the Wi-Fi schedule.
export const WIFI_CONFIRM = "wifi";

export const WIFI_BANDS = ["band2_4", "band5_1"] as const;
export type WifiBand = (typeof WIFI_BANDS)[number];

// Guest duration in seconds the app offers; -1 = always (docs/protocol/wifi.md section 3).
export const GUEST_DURATIONS = [3600, 14400, 86400, -1] as const;
export const GUEST_SECURITIES = ["none", "wpa2"] as const;
// The main network is never offered "none"; no WPA3 on the M4's host object.
export const MAIN_SECURITIES = ["wpa2", "wpa2+wpa"] as const;

// Sizes from docs/protocol/wifi.md "Validation before sending".
export const SSID_MAX_BYTES = 32;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 63;

// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;
export const ssidSchema = z
  .string()
  .refine((v) => new TextEncoder().encode(v).length >= 1, "Enter a network name")
  .refine((v) => new TextEncoder().encode(v).length <= SSID_MAX_BYTES, "Name is at most 32 bytes")
  .refine((v) => !CONTROL.test(v), "Name cannot contain control characters");
export const passwordSchema = z
  .string()
  .regex(/^[\x20-\x7e]*$/, "Password uses printable ASCII only")
  .min(PASSWORD_MIN, "Password is 8 to 63 characters")
  .max(PASSWORD_MAX, "Password is 8 to 63 characters");

const text = z.union([z.string(), z.number()]);
const network = z.looseObject({
  enable: z.boolean().optional(),
  ssid: z.string().optional(), // base64
  password: z.string().optional(), // base64
  encryption_mode: z.string().optional(),
});
// 0x4009. Both bands carry the same objects (docs/protocol/wifi.md).
export const wirelessBandSchema = z.looseObject({
  host: network.extend({ enable_hide_ssid: z.boolean().optional() }).optional(),
  guest: network
    .extend({ access_duration: text.optional(), remain_time: text.optional() })
    .optional(),
  iot: z.looseObject({}).optional(),
  radio: z.looseObject({}).optional(),
  backhaul: z.looseObject({}).optional(),
});
export const wirelessReadSchema = z.looseObject({
  band2_4: wirelessBandSchema.optional(),
  band5_1: wirelessBandSchema.optional(),
});
export type WirelessRead = z.infer<typeof wirelessReadSchema>;

export const enableReadSchema = z.looseObject({ enable: z.boolean() });
// 0x43C2. Times are ints, minutes after midnight in the router's time zone.
export const scheduleReadSchema = z.looseObject({
  has_set_wifi_schedule: z.boolean(),
  enable: z.boolean(),
  time_begin: z.number().int(),
  time_end: z.number().int(),
  enable_band2_4: z.boolean(),
});

// GET /api/wifi. No password, no raw read.
export const wifiViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  main: z.object({
    ssid: z.string().nullable(),
    security: z.string().nullable(),
    hidden: z.boolean().nullable(),
    bands: z.object({ band2_4: z.boolean().nullable(), band5_1: z.boolean().nullable() }),
  }),
  guest: z.object({
    enabled: z.boolean().nullable(),
    ssid: z.string().nullable(),
    security: z.string().nullable(),
    hasPassword: z.boolean(),
    durationSeconds: z.number().nullable(),
    remainingSeconds: z.number().nullable(),
  }),
  fastRoaming: z.boolean().nullable(),
  beamforming: z.boolean().nullable(),
  schedule: z
    .object({
      enabled: z.boolean(),
      timeBegin: z.number().int(),
      timeEnd: z.number().int(),
      keep24GhzOn: z.boolean(),
    })
    .nullable(),
});
export type WifiView = z.infer<typeof wifiViewSchema>;

// GET /api/wifi/passwords: the only place a password leaves the server.
export const wifiPasswordsSchema = z.object({
  main: z.string().nullable(),
  guest: z.string().nullable(),
});

// POST /api/wifi/guest. A toggle goes alone (the verified delta); name,
// security, password and duration may go together. Opening a network sends no password.
export const guestRequestSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    ssid: ssidSchema.optional(),
    security: z.enum(GUEST_SECURITIES).optional(),
    password: passwordSchema.optional(),
    durationSeconds: z
      .number()
      .refine(
        (v) => (GUEST_DURATIONS as readonly number[]).includes(v),
        "Pick 1 hour, 4 hours, 1 day or Always",
      )
      .optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change")
  .refine(
    (v) => v.enabled === undefined || Object.values(v).filter((x) => x !== undefined).length === 1,
    "Turn the Guest Network on or off on its own",
  )
  .refine(
    (v) => !(v.security === "none" && v.password !== undefined),
    "An open network has no password",
  );

// POST /api/wifi/main: every key is a main-network change (guarded, typed word).
// A Band toggle (`band` + `bandEnabled`) goes alone.
export const mainRequestSchema = z
  .strictObject({
    ssid: ssidSchema.optional(),
    password: passwordSchema.optional(),
    security: z.enum(MAIN_SECURITIES).optional(),
    hidden: z.boolean().optional(),
    band: z.enum(WIFI_BANDS).optional(),
    bandEnabled: z.boolean().optional(),
    confirm: z.string(),
  })
  .refine(
    (v) => (v.band === undefined) === (v.bandEnabled === undefined),
    "Pick a band and on or off",
  )
  .refine((v) => {
    const { confirm: _c, ...rest } = v;
    const keys = Object.entries(rest).filter(([, x]) => x !== undefined);
    return keys.length > 0 && (v.band === undefined || keys.length === 2);
  }, "Change a band on its own, or change name, password, security and hide");

export const enabledRequestSchema = z.strictObject({ enabled: z.boolean() });
const minutes = z.number().int().min(0, "0 to 1439").max(1439, "0 to 1439");
export const scheduleRequestSchema = z
  .strictObject({
    enabled: z.boolean(),
    timeBegin: minutes,
    timeEnd: minutes,
    keep24GhzOn: z.boolean(),
    confirm: z.string(),
  })
  .refine((v) => v.timeBegin !== v.timeEnd, "Start and end must differ");
