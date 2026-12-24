import { z } from "zod";
import { readMetaSchema } from "./clients.ts";

// Wi-Fi: main network, Guest Network and the extras (Fast Roaming, Beamforming,
// Wi-Fi schedule). Wire shapes and sources: docs/protocol/wifi.md. Router bodies
// parse loose (unknown keys survive). Passwords never appear in a view: only
// the reveal endpoint returns them.

// Typed confirmation word: WIRELESS_SET (main network) and the Wi-Fi schedule.
export const WIFI_CONFIRM = "wifi";
// The Wi-Fi Schedule has its own word: it turns radios off.
export const SCHEDULE_CONFIRM = "wifi-schedule";
export const ECO_CONFIRM = "eco";
export const WPS_CONFIRM = "wps";

// Guest bandwidth limit, the app's units: Kbps, 1 Mbps = 1000 (QoS uses 1024); -1 = not set.
export const KBPS_PER_MBPS = 1000;
export const GUEST_LIMIT_MIN_MBPS = 1;
export const GUEST_LIMIT_MAX_MBPS = 1000;
export const GUEST_LIMIT_MIN_KBPS = GUEST_LIMIT_MIN_MBPS * KBPS_PER_MBPS;
export const GUEST_LIMIT_MAX_KBPS = GUEST_LIMIT_MAX_MBPS * KBPS_PER_MBPS;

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
  refreshing: z.boolean().optional(),
  main: z.object({
    ssid: z.string().nullable(),
    security: z.string().nullable(),
    hidden: z.boolean().nullable(),
    bands: z.object({ band2_4: z.boolean().nullable(), band5_1: z.boolean().nullable() }),
  }),
  // The IoT Network; null when the Deco does not report one on both bands.
  iot: z
    .object({
      enabled: z.boolean(),
      bands: z.object({ band2_4: z.boolean(), band5_1: z.boolean() }),
      ssid: z.string(),
      security: z.string(),
      hasPassword: z.boolean(),
      // false: WPA3, a VLAN or another security, none of which has been written on this Deco.
      asTried: z.boolean(),
      // true: the bands hold different names or passwords.
      bandsDiffer: z.boolean(),
    })
    .nullable(),
  // Which of the newer bodies this Deco has verified: false means shown read-only.
  verified: z.object({
    guestAccess: z.boolean(),
    guestLimit: z.boolean(),
    iot: z.boolean(),
  }),
  guest: z.object({
    enabled: z.boolean().nullable(),
    // Off on both bands (what a limit or local access change needs).
    off: z.boolean(),
    ssid: z.string().nullable(),
    security: z.string().nullable(),
    hasPassword: z.boolean(),
    durationSeconds: z.number().nullable(),
    remainingSeconds: z.number().nullable(),
    // Allow Local Access: the inverse of host_isolation.
    localAccess: z.boolean().nullable(),
    accessDiffers: z.boolean(),
    // Kbps as read; -1 = not set.
    limit: z
      .object({ enabled: z.boolean(), downstreamKbps: z.number(), upstreamKbps: z.number() })
      .nullable(),
  }),
});
export type WifiView = z.infer<typeof wifiViewSchema>;

// GET /api/wifi/fast-roaming and /api/wifi/beamforming; null when not reported.
export const wifiSwitchViewSchema = readMetaSchema.extend({ enabled: z.boolean().nullable() });
export type WifiSwitchView = z.infer<typeof wifiSwitchViewSchema>;

// GET /api/wifi/schedule.
export const wifiScheduleViewSchema = readMetaSchema.extend({
  schedule: z
    .object({
      enabled: z.boolean(),
      timeBegin: z.number().int(),
      timeEnd: z.number().int(),
      keep24GhzOn: z.boolean(),
    })
    .nullable(),
  // Which bodies this Deco has verified.
  verified: z.object({ scheduleOff: z.boolean(), scheduleOn: z.boolean() }),
});
export type WifiScheduleView = z.infer<typeof wifiScheduleViewSchema>;

// GET /api/wifi/passwords: the only place a password leaves the server.
export const wifiPasswordsSchema = z.object({
  main: z.string().nullable(),
  guest: z.string().nullable(),
  iot: z.string().nullable(),
});

// POST /api/wifi/guest/local-access. Turning it on lets guests reach the home network, so the
// caller says it showed that.
export const localAccessRequestSchema = z
  .strictObject({ localAccess: z.boolean(), acknowledged: z.boolean().optional() })
  .refine(
    (v) => !v.localAccess || v.acknowledged === true,
    "Confirm that guests reach your network",
  );

export const GUEST_ON_REASON =
  "The limit and local access are only changed while the Guest Network is off (a change while it is on has not been tried on this Deco): turn the Guest Network off first, or use the Deco app";
export const GUEST_ACCESS_DIFFERS_REASON =
  "Local access differs between 2.4 GHz and 5 GHz: changing it has not been tried on this Deco; the Deco app can change it";
export const IOT_BANDS_REASON =
  "The IoT Network's name or password differs between 2.4 GHz and 5 GHz: changing it has not been tried on this Deco; the Deco app can change it";
export const IOT_5GHZ_REASON =
  "The IoT Network's 5 GHz is on: turning on 2.4 GHz over it has not been tried on this Deco; turn the IoT Network off first, or use the Deco app";
export const IOT_ON_REASON =
  "Turn the IoT Network off to change its name or password: a change while it is on, or turning on 5 GHz, has not been tried on this Deco";
export const IOT_SETUP_REASON =
  "The IoT Network uses WPA3, a VLAN or a security other than WPA2: changing it has not been tried on this Deco; the Deco app can change it";
export const ECO_CUSTOM_ON_REASON =
  "ECO Mode has a custom time: turning it on with one has not been tried on this Deco";

// POST /api/wifi/guest/limit. A speed left out is written back exactly as read.
const mbps = z
  .number("Enter a speed in Mbps")
  .int("Whole Mbps only")
  .min(GUEST_LIMIT_MIN_MBPS, "1 to 1000 Mbps")
  .max(GUEST_LIMIT_MAX_MBPS, "1 to 1000 Mbps");
export const guestLimitRequestSchema = z.strictObject({
  enabled: z.boolean(),
  downstreamMbps: mbps.optional(),
  upstreamMbps: mbps.optional(),
});

// POST /api/wifi/iot. The switch goes alone (on = 2.4 GHz only, off = both bands); name and
// password are the settings form.
export const iotRequestSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    ssid: ssidSchema.optional(),
    password: passwordSchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change")
  .refine(
    (v) => v.enabled === undefined || (v.ssid === undefined && v.password === undefined),
    "Turn the IoT Network on or off on its own",
  );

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
  .refine((v) => !v.enabled || v.timeBegin !== v.timeEnd, "Start and end must differ");

// ECO Mode: GET /api/wifi/eco and POST /api/wifi/eco (low_power only).
export const ecoViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  eco: z
    .object({
      enabled: z.boolean(),
      type: z.string(),
      scheduleMode: z.string(),
      timeBegin: z.number().int(),
      timeEnd: z.number().int(),
    })
    .nullable(),
  verified: z.boolean(),
});
export type EcoView = z.infer<typeof ecoViewSchema>;
export const ecoRequestSchema = z
  .strictObject({
    enabled: z.boolean(),
    scheduleMode: z.enum(["all_day", "custom"]),
    timeBegin: minutes,
    timeEnd: minutes,
    confirm: z.string(),
  })
  .refine(
    (v) => !v.enabled || v.scheduleMode !== "custom" || v.timeBegin !== v.timeEnd,
    "Start and end must differ",
  );

// WPS: GET /api/wifi/wps and POST /api/wifi/wps.
export const wpsViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  devices: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      main: z.boolean(),
      scanning: z.boolean(),
      remainingSeconds: z.number().int(),
      joined: z.boolean(),
      errorCode: z.number().int(),
    }),
  ),
  seconds: z.number().int(),
  hidden: z.boolean(),
  verified: z.boolean(),
});
export type WpsView = z.infer<typeof wpsViewSchema>;
export const wpsRequestSchema = z.strictObject({
  deviceId: z.string().min(1),
  action: z.enum(["start", "stop"]),
  confirm: z.string(),
});

// ECO Mode (0x43C0 / 0x43C1) and WPS (0x4215 / 0x4216); docs/protocol/eco.md and wifi.md.
export const ECO_SCHEDULE_MODES = ["all_day", "custom"] as const;
const clock = z.number().int().min(0).max(1439);
const powerMode = z.looseObject({
  type: z.string(),
  schedule_mode: z.string(),
  time_begin: z.number().int(),
  time_end: z.number().int(),
});
export const ecoReadSchema = z.looseObject({
  enable: z.boolean(),
  has_set_eco_mode: z.boolean(),
  power_mode: powerMode,
  duration: z.record(z.string(), z.number()),
});
export const ecoWriteSchema = z.strictObject({
  enable: z.boolean(),
  has_set_eco_mode: z.literal(true),
  power_mode: z.strictObject({
    type: z.string(),
    schedule_mode: z.enum(ECO_SCHEDULE_MODES),
    time_begin: clock,
    time_end: clock,
  }),
  duration: z.record(z.string(), z.number()),
});
export const scheduleWriteSchema = z.strictObject({
  has_set_wifi_schedule: z.literal(true),
  enable: z.boolean(),
  time_begin: clock,
  time_end: clock,
  enable_band2_4: z.boolean(),
});
// 0x427C, from the app's data model: `time` is epoch seconds. Absent (status 12) on the test M4.
export const systemTimeReadSchema = z.looseObject({
  tz_region: z.string().min(1),
  time: z.number().int().positive(),
});
const wpsItem = {
  device_id: z.string().min(1),
  wps_state: z.string(),
  remaing_time: z.number().int(), // the Deco's spelling
  client_accessed: z.boolean(),
  last_error_code: z.number().int(),
};
export const wpsReadSchema = z.looseObject({
  wps_list: z.array(z.looseObject(wpsItem)),
  scanning_time: z.number().int().positive(),
});
export const wpsWriteSchema = z.strictObject({
  wps_list: z
    .array(
      z.strictObject({
        ...wpsItem,
        wps_state: z.enum(["scanning", "idle"]),
        remaing_time: z.number().int().positive(),
      }),
    )
    .length(1),
});
