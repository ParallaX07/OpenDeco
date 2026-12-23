import { z } from "zod";

// QoS bandwidth (0x4219 / 0x421A, docs/protocol/qos.md). The router's unit is Kbps with
// 1024 Kbps to the Mbps the app shows; the app takes 1 Mbps to 1000 Mbps.
export const QOS_KBPS_PER_MBPS = 1024;
export const QOS_MIN_MBPS = 1;
export const QOS_MAX_MBPS = 1000;
export const QOS_CONFIRM = "qos";
// In the error of an undo that was not sent because it would have turned QoS back on.
export const QOS_KEPT_OFF = "QoS stays off";

export const bandwidthReadSchema = z.looseObject({
  enable: z.boolean(),
  has_set_bandwidth: z.boolean().optional(),
  upstream_bandwidth: z.number().int(),
  downstream_bandwidth: z.number().int(),
  upstream_bandwidth_max: z.number().int(),
  downstream_bandwidth_max: z.number().int(),
});
export type BandwidthRead = z.infer<typeof bandwidthReadSchema>;

// A fresh Deco reports 100 (under the app's 1 Mbps minimum) with has_set_bandwidth false:
// that means "not set", never a rate.
export const bandwidthIsSet = (r: {
  has_set_bandwidth?: boolean;
  upstream_bandwidth?: number;
  downstream_bandwidth?: number;
}) =>
  r.has_set_bandwidth === true &&
  (r.upstream_bandwidth ?? 0) >= QOS_KBPS_PER_MBPS &&
  (r.downstream_bandwidth ?? 0) >= QOS_KBPS_PER_MBPS;

const mbps = z
  .number({ error: "Enter a speed in Mbps" })
  .min(QOS_MIN_MBPS, `At least ${QOS_MIN_MBPS} Mbps`)
  .max(QOS_MAX_MBPS, `At most ${QOS_MAX_MBPS} Mbps`);

export const bandwidthFormSchema = z.object({ downMbps: mbps, upMbps: mbps });
export type BandwidthForm = z.infer<typeof bandwidthFormSchema>;

// Without rates, the ones the Deco already holds are kept.
export const bandwidthRequestSchema = z
  .object({
    enable: z.boolean(),
    downMbps: mbps.optional(),
    upMbps: mbps.optional(),
    confirm: z.string().optional(),
  })
  .refine((v) => (v.downMbps === undefined) === (v.upMbps === undefined), {
    message: "Give both speeds",
  });
export type BandwidthRequest = z.infer<typeof bandwidthRequestSchema>;

const writable = z.object({ ok: z.boolean(), reason: z.string().nullable() });

export const qosViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  // null: the Deco did not answer the bandwidth read in the shape we know.
  bandwidth: z
    .object({
      enabled: z.boolean(),
      // null while not set.
      downMbps: z.number().nullable(),
      upMbps: z.number().nullable(),
      maxDownMbps: z.number(),
      maxUpMbps: z.number(),
    })
    .nullable(),
  writable,
  // Devices with High Priority on.
  devices: z.array(
    z.object({ mac: z.string(), name: z.string(), remainTime: z.number().nullable() }),
  ),
  countMax: z.number().nullable(),
});
export type QosView = z.infer<typeof qosViewSchema>;
