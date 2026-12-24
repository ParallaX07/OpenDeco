// Network Optimization: the scan reply (the only shape we know is the app's data model,
// docs/protocol/optimization.md) and what the panel shows of it.
import { z } from "zod";
import { WIFI_BANDS } from "./wifi.ts";

// NETWORK_OPTIMIZATION_SCAN (0x424F): no body, this reply is the result. Times are seconds.
export const scanResultSchema = z.looseObject({
  need_optimize: z.boolean(),
  optimize_item: z.looseObject({ channel: z.boolean().optional() }).optional(),
  scan_time: z.number().optional(),
  optimize_time: z.number().optional(),
});
export type ScanResult = z.infer<typeof scanResultSchema>;

export const OPTIMIZE_WORD = "optimize";

// POST /api/optimization/optimize. The gate checks the word.
export const optimizeRequestSchema = z.object({ confirm: z.string() });

export const bandChannelSchema = z.object({
  band: z.enum(WIFI_BANDS),
  // The main network's switch for this band; null when the Deco does not report it.
  enabled: z.boolean().nullable(),
  // WIRELESS_GET backhaul.channel: the channel the Deco is on (radio.channel "0" means auto).
  channel: z.number().int().nullable(),
});
export type BandChannel = z.infer<typeof bandChannelSchema>;

type Band = { host?: { enable?: unknown }; backhaul?: { channel?: unknown } };

// What each band of a WIRELESS_GET result shows.
export function bandChannels(wireless: unknown): BandChannel[] {
  const read = (wireless ?? {}) as Record<string, Band | undefined>;
  return WIFI_BANDS.flatMap((band) => {
    const b = read[band];
    if (!b) return [];
    const { enable } = b.host ?? {};
    const { channel } = b.backhaul ?? {};
    return [
      {
        band,
        enabled: typeof enable === "boolean" ? enable : null,
        channel: Number.isInteger(channel) ? (channel as number) : null,
      },
    ];
  });
}

const writableSchema = z.object({ ok: z.boolean(), reason: z.string().nullable() });

// GET /api/optimization. It never scans.
export const optimizationViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  scannable: writableSchema,
  writable: writableSchema,
  bands: z.array(bandChannelSchema),
  // A scan is running now.
  scanning: z.boolean(),
  // The last scan that answered. `fresh`: recent enough for Optimize.
  scan: z
    .object({
      at: z.number().int(),
      needOptimize: z.boolean(),
      optimizeTime: z.number().nullable(),
      fresh: z.boolean(),
    })
    .nullable(),
  // Channels before and after the last Optimize that was read back.
  result: z
    .object({
      at: z.number().int(),
      jobId: z.number().int(),
      before: z.array(bandChannelSchema),
      after: z.array(bandChannelSchema),
      changed: z.array(z.string()),
    })
    .nullable(),
});
export type OptimizationView = z.infer<typeof optimizationViewSchema>;

export const scanResponseSchema = z.object({ needOptimize: z.boolean() });

export const KEPT_CHANNELS = "The Deco kept the same channels";

// Every band reads the channel it had: no proof that Optimize did anything. A band whose main
// switch is off still has a backhaul channel, so it counts too.
export const keptChannels = (before: BandChannel[], after: BandChannel[]): boolean =>
  before.every((b) => after.find((a) => a.band === b.band)?.channel === b.channel);
