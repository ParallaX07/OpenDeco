import { z } from "zod";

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
});
export type ClientView = z.infer<typeof clientViewSchema>;

// Every read-backed view carries when its oldest read was made and whether any
// of it is the last known value rather than a fresh read.
export const readMetaSchema = z.object({ readAt: z.number().int(), stale: z.boolean() });

export const clientsViewSchema = readMetaSchema.extend({
  clients: z.array(clientViewSchema),
});
export type ClientsView = z.infer<typeof clientsViewSchema>;

export const clientDetailViewSchema = readMetaSchema.extend({ client: clientViewSchema });
export type ClientDetailView = z.infer<typeof clientDetailViewSchema>;

// 503 body: the session is not usable and nothing is cached yet.
export const unavailableSchema = z.object({
  error: z.string(),
  session: z.object({ state: z.string(), retryAt: z.number().int().nullable() }),
});
