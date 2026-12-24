import { z } from "zod";
import { ipv4ToInt } from "../ipv4.ts";
import { parseMac } from "../mac.ts";

// API views of the client list. MACs are returned to logged-in sessions only
// and never logged. Speeds are KB/s as the router reports them.
export const clientTypeSchema = z.enum([
  "phone",
  "computer",
  "tablet",
  "tv",
  "iot",
  "entertainment",
  "printer",
  "camera",
  "other",
]);
export type ClientType = z.infer<typeof clientTypeSchema>;

export const clientBandSchema = z.enum(["2.4", "5", "wired"]);
export type ClientBand = z.infer<typeof clientBandSchema>;

export const clientViewSchema = z.object({
  mac: z.string(),
  name: z.string(),
  type: clientTypeSchema,
  online: z.boolean(),
  ip: z.string().nullable(),
  nodeId: z.string().nullable(),
  nodeName: z.string().nullable(),
  band: clientBandSchema.nullable(),
  downKBps: z.number().nullable(),
  upKBps: z.number().nullable(),
  // Signal bars 0-4 and dBm, wireless clients only.
  signalLevel: z.number().nullable(),
  signalDbm: z.number().nullable(),
  isMe: z.boolean(),
  // From the bundled IEEE list; "Private address" for a randomised MAC, null when unknown.
  vendor: z.string().nullable(),
});
export type ClientView = z.infer<typeof clientViewSchema>;

// Every read-backed view carries when its oldest read was made and whether any
// of it is the last known value rather than a fresh read.
export const readMetaSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  // The server is reading it again right now; absent otherwise.
  refreshing: z.boolean().optional(),
});

export const clientsViewSchema = readMetaSchema.extend({
  clients: z.array(clientViewSchema),
});
export type ClientsView = z.infer<typeof clientsViewSchema>;

// --- Client actions: rename, device type, block, reservations, local notes ---

// Name limit as the Deco app's rename screen enforces it (Atlantis
// client_name.go:58-69): 1-64 bytes of UTF-8, no control characters.
export const CLIENT_NAME_MAX_BYTES = 64;
// eslint-disable-next-line no-control-regex -- matching them is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
export const clientNameSchema = z
  .string()
  .refine((v) => v.trim() !== "", "Enter a name")
  .refine((v) => new TextEncoder().encode(v).length <= CLIENT_NAME_MAX_BYTES, "Name is too long")
  .refine((v) => !CONTROL_CHARS.test(v), "Name has control characters");

// The `client_type` values of the app's own picker (docs/protocol/clients.md
// section 2; never `tv`). The device-type write is an inferred shape.
export const CLIENT_TYPE_WIRE = [
  "phone",
  "pc",
  "laptop",
  "tablet",
  "entertainment",
  "printer",
  "iot_device",
  "other",
] as const;
export const clientRenameRequestSchema = z.object({ name: clientNameSchema });
export const clientTypeRequestSchema = z.object({ type: z.enum(CLIENT_TYPE_WIRE) });

// Local-only alias, notes and tags (device_meta). Never sent to the Deco.
// ceiling: sized for a note on a device; raise if real use hits them.
export const META_ALIAS_MAX_CHARS = 64;
export const META_NOTES_MAX_CHARS = 1000;
export const META_TAGS_MAX = 10;
export const META_TAG_MAX_CHARS = 24;
export const deviceMetaSchema = z.object({
  alias: z.string().trim().max(META_ALIAS_MAX_CHARS).nullable(),
  notes: z.string().max(META_NOTES_MAX_CHARS).nullable(),
  tags: z.array(z.string().trim().min(1).max(META_TAG_MAX_CHARS)).max(META_TAGS_MAX),
  // The panel refuses to block it, whoever asks. Local only.
  protected: z.boolean(),
});
export type DeviceMeta = z.infer<typeof deviceMetaSchema>;

// The meta form: tags are typed as one comma-separated line, blanks dropped.
export const deviceMetaFormSchema = z
  .object({ alias: z.string(), notes: z.string(), tags: z.string(), protected: z.boolean() })
  .transform((v) => ({
    alias: v.alias.trim() || null,
    notes: v.notes.trim() || null,
    tags: v.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    protected: v.protected,
  }))
  .pipe(deviceMetaSchema);

// Why a client cannot be blocked, or its reservation cannot be changed. The UI
// mirrors the server's check from these.
export const guardReasonSchema = z.enum([
  "self", // the device making the request
  "panel_host", // the machine running the panel
  "deco_node", // a Deco unit
  "gateway", // the main Deco's LAN or upstream address
  "requester_unknown", // the request's address could not be read: refused to be safe
  "protected", // marked protected in this panel
  "already_blocked",
  "list_full",
]);
export type GuardReason = z.infer<typeof guardReasonSchema>;
export const guardSchema = z.object({ reason: guardReasonSchema, message: z.string() });

// --- Client settings: isolation, Mesh Technology, Specified Connection, remove ---

// Typed words for a Specified Connection pin and for removing several clients.
export const PIN_CONFIRM = "pin";
export const REMOVE_ALL_CONFIRM = "clear";
export const linkBandSchema = z.enum(["band2_4", "band5"]);
export type LinkBand = z.infer<typeof linkBandSchema>;
export const LINK_BAND_LABELS: Record<LinkBand, string> = { band2_4: "2.4 GHz", band5: "5 GHz" };

export const LINK_UNTRIED_REASON =
  "Only Auto, or the Deco and band this device uses now (both together), have been tried on this Deco. For anything else use the Deco app.";

export const ISOLATION_OFF_REASON = "Turn on Device Isolation first (More, Device Isolation).";
export const ISOLATION_LIST_REASON = "Clear the list in the Deco app first.";

export const clientSwitchRequestSchema = z.object({ enabled: z.boolean() });
// null = Auto. `confirm` is the typed word, needed for anything but Auto and Auto.
export const linkPriorityRequestSchema = z.object({
  node: z.string().min(1).nullable(),
  band: linkBandSchema.nullable(),
  confirm: z.string().optional(),
});
export type LinkPriorityRequest = z.infer<typeof linkPriorityRequestSchema>;
export const clearAllRequestSchema = z.object({ confirm: z.string() });

const settingSchema = z.object({ ok: z.boolean(), reason: z.string().nullable() });

// What each setting is now and whether the panel may change it (and why not).
export const clientSettingsSchema = z.object({
  type: z.object({ value: z.string().nullable(), writable: settingSchema }),
  // null: the Deco reports no such setting for this client.
  mesh: z.object({ enabled: z.boolean(), writable: settingSchema }).nullable(),
  isolation: z.object({ enabled: z.boolean(), writable: settingSchema }).nullable(),
  link: z
    .object({
      node: z.string().nullable(),
      band: linkBandSchema.nullable(),
      // Connected Decos and bands that are on: the only ones offered.
      nodes: z.array(z.object({ id: z.string(), name: z.string() })),
      bands: z.array(linkBandSchema),
      // The Deco and band it uses now: the only pin that has been tried.
      current: z.object({ node: z.string(), band: linkBandSchema }).nullable(),
      // Pinning, and going back to Auto.
      writable: settingSchema,
      auto: settingSchema,
    })
    .nullable(),
  // Offline clients only.
  remove: settingSchema.nullable(),
});
export type ClientSettings = z.infer<typeof clientSettingsSchema>;

// The global switch, the clients on its list, and Clear All.
export const clientIsolationViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  enabled: z.boolean(),
  devices: z.array(
    z.object({
      mac: z.string(),
      name: z.string(),
      online: z.boolean(),
      // Why this one can't be removed now.
      removeReason: z.string().nullable().optional(),
    }),
  ),
  // Turning it on, and off.
  writable: settingSchema,
  off: settingSchema,
});
export type ClientIsolationView = z.infer<typeof clientIsolationViewSchema>;

// GET /api/client-isolation/clear-all: Clear All needs every list the block guard does.
export const clearAllViewSchema = readMetaSchema.extend({
  // Offline clients that would be removed.
  count: z.number().int(),
  writable: settingSchema,
});
export type ClearAllView = z.infer<typeof clearAllViewSchema>;

// High Priority for one client: seconds it lasts, -1 for always, null to turn it off.
export const PRIORITY_CHOICES = [
  { seconds: -1, label: "Always" },
  { seconds: 3600, label: "1 hour" },
  { seconds: 7200, label: "2 hours" },
  { seconds: 14_400, label: "4 hours" },
] as const;
// The one time tried on the test M4 (job 126): the other choices and Always are refused until tried.
export const PRIORITY_TESTED_SECONDS = 3600;
export const PRIORITY_UNTESTED = "Not tested on this Deco: set it in the Deco app.";
// Mesh Technology, Device Isolation, Specified Connection and rename echo the priority fields.
export const PRIORITY_OFF_FIRST = "Choose Off for High Priority first.";
// The note of an undo that could only give a priority back for the tried time.
export const PRIORITY_RESTORED_SHORT =
  "High Priority is back on for 1 hour; check its time in the Deco app";
export const priorityRequestSchema = z.object({
  seconds: z.union([z.literal(-1), z.literal(3600), z.literal(7200), z.literal(14_400), z.null()]),
});
export type PriorityRequest = z.infer<typeof priorityRequestSchema>;

export const clientDetailViewSchema = readMetaSchema.extend({
  client: clientViewSchema,
  blocked: z.boolean(),
  // The reserved IP for this client, if any.
  reservation: z.object({ ip: z.string() }).nullable(),
  // Turning it on needs QoS on with a bandwidth set.
  priority: z.object({
    enabled: z.boolean(),
    remainTime: z.number().nullable(),
    countMax: z.number().nullable(),
    // QoS on with a bandwidth set (BANDWIDTH_GET); null when it could not be read.
    qosReady: z.boolean().nullable(),
    // Turning it on or changing it, and turning it off.
    writable: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
    off: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  }),
  // Local alias/notes/tags; the router name stays in `client.name`.
  meta: deviceMetaSchema.nullable(),
  canBlock: z.boolean(),
  blockRefusal: guardSchema.nullable(),
  // A reservation can be added for this client (not a Deco unit, and a device
  // that is this one or the panel host only at its current address).
  canAddReservation: z.boolean(),
  // A reservation can be edited/removed (not the panel host or this device).
  canEditReservation: z.boolean(),
  settings: clientSettingsSchema,
});
export type ClientDetailView = z.infer<typeof clientDetailViewSchema>;

// GET /api/clients/:mac/access: the Block and Address Reservation cards, which need fewer reads.
export const clientAccessViewSchema = clientDetailViewSchema.pick({
  readAt: true,
  stale: true,
  refreshing: true,
  blocked: true,
  reservation: true,
  canBlock: true,
  blockRefusal: true,
  canAddReservation: true,
  canEditReservation: true,
});
export type ClientAccessView = z.infer<typeof clientAccessViewSchema>;

export const blockedViewSchema = readMetaSchema.extend({
  maxCount: z.number().nullable(),
  clients: z.array(
    z.object({
      mac: z.string(),
      name: z.string(),
      type: clientTypeSchema,
      meta: deviceMetaSchema.nullable(),
    }),
  ),
});
export type BlockedView = z.infer<typeof blockedViewSchema>;

export const reservationViewSchema = readMetaSchema.extend({
  maxCount: z.number().nullable(),
  lan: z.object({ ip: z.string(), mask: z.string() }),
  reservations: z.array(
    z.object({
      mac: z.string(),
      ip: z.string(),
      // The client's name when the MAC is in the client list.
      name: z.string().nullable(),
      online: z.boolean(),
      // False for the panel host and the requesting device.
      editable: z.boolean(),
    }),
  ),
});
export type ReservationView = z.infer<typeof reservationViewSchema>;

// `mac`: as listed, or any form of a new MAC (a custom reservation).
export const reservationAddRequestSchema = z.object({ mac: z.string().min(1), ip: z.string() });
export const reservationEditRequestSchema = z.object({ mac: z.string().min(1), ip: z.string() });
// The reservation form: the same fields, with the checks the server makes first
// so a typo is caught before a request (the server still has the last word).
export const reservationFormSchema = reservationAddRequestSchema.extend({
  mac: z.string().refine((v) => parseMac(v) !== null, "Enter a valid MAC address"),
  ip: z.string().refine((v) => ipv4ToInt(v) !== null, "Enter a valid IPv4 address"),
});
export type ReservationForm = z.infer<typeof reservationFormSchema>;
export const reservationRemoveRequestSchema = z.object({ mac: z.string().min(1) });

// 503 body: the session is not usable and nothing is cached yet.
export const unavailableSchema = z.object({
  error: z.string(),
  session: z.object({ state: z.string(), retryAt: z.number().int().nullable() }),
});

// GET /api/client-ipv6: each client's IPv6 addresses (empty while IPv6 is off).
export const clientIpv6ViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  // The Deco's IPv6 prefix, to shorten addresses on it.
  prefix: z.string().nullable(),
  clients: z.array(z.object({ mac: z.string(), ips: z.array(z.string()) })),
});
export type ClientIpv6View = z.infer<typeof clientIpv6ViewSchema>;
