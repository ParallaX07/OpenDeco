import { z } from "zod";

// Monthly Report (0x40E0, docs/protocol/report.md). Every part is optional: what the Deco leaves
// out is left out of the screen. It holds client names and MACs: never log it.
const count = z.number().int().nonnegative();
const flow = z.number().nonnegative();

export const reportReadSchema = z.array(
  z.looseObject({
    year: z.number().int(),
    month: z.number().int().min(1).max(12),
    calculate_daily_flow: z
      .looseObject({
        flow_count_list: z.array(flow).optional(),
        total_flow: flow.optional(),
        client_flow_list: z
          .array(z.looseObject({ mac: z.string(), name: z.string().optional(), flow }))
          .optional(),
      })
      .optional(),
    // The app's own spelling.
    calculat_daily_clients: z
      .looseObject({
        client_count_list: z.array(count).optional(),
        new_client_list: z
          .array(
            z.looseObject({
              date: z.string().optional(),
              name: z.string().optional(),
              mac: z.string(),
            }),
          )
          .optional(),
      })
      .optional(),
    network_optimization: z
      .looseObject({ scan_count: count.optional(), optimize_count: count.optional() })
      .optional(),
  }),
);

export const reportSettingReadSchema = z.looseObject({ enable: z.boolean() });
export const reportSettingRequestSchema = z.object({ enable: z.boolean() });

export const reportViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  setting: z.object({
    // null: the Deco did not answer.
    enabled: z.boolean().nullable(),
    writable: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  }),
  // Newest first. Traffic is in KB (1024 steps, the app's reading).
  months: z.array(
    z.object({
      year: z.number(),
      month: z.number(),
      totalKb: z.number().nullable(),
      // Index 0 is day 1 (inferred).
      dailyKb: z.array(z.number()),
      topClients: z.array(z.object({ mac: z.string(), name: z.string(), kb: z.number() })),
      dailyClients: z.array(z.number()),
      newClients: z.array(z.object({ mac: z.string(), name: z.string(), date: z.string() })),
      scans: z.number().nullable(),
      optimizations: z.number().nullable(),
    }),
  ),
});
export type ReportView = z.infer<typeof reportViewSchema>;
export type ReportMonth = ReportView["months"][number];
