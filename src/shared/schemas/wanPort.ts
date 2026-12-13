import { z } from "zod";

// Advanced -> WAN Port: read-only (docs/protocol/wan.md section 3). 0x4242.
export const wanPortReadSchema = z.looseObject({
  fixed_wan_port: z.number().optional(), // -1: none fixed
  type: z.string().optional(), // "auto"
  linked_port: z.number().optional(),
  port_list: z
    .array(
      z.looseObject({
        port: z.number(),
        is_iptv: z.boolean().optional(),
        ethernet_physical_speed: z.number().optional(),
      }),
    )
    .optional(),
});

export const wanPortViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  // "auto" while the Deco picks the WAN port itself.
  mode: z.string().nullable(),
  fixedPort: z.number().nullable(),
  linkedPort: z.number().nullable(),
  ports: z.array(
    z.object({ port: z.number(), isIptv: z.boolean(), speedMbps: z.number().nullable() }),
  ),
  readOnlyReason: z.string(),
});
export type WanPortView = z.infer<typeof wanPortViewSchema>;
