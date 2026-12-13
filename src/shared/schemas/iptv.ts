import { z } from "zod";

// Advanced -> IPTV/VLAN: read-only (docs/protocol/wan.md section 4). 0x4224
// (IPTV) and 0x420D (VLAN). The ids and priority are strings on the wire.
export const iptvReadSchema = z.looseObject({
  enable: z.boolean().optional(),
  type: z.string().optional(),
  vlan_id: z.union([z.string(), z.number()]).optional(),
  vlan_priority: z.union([z.string(), z.number()]).optional(),
  iptv_port: z.looseObject({ port_mode: z.string().optional() }).optional(),
});
export const vlanReadSchema = z.looseObject({
  vlan: z
    .looseObject({
      enable: z.boolean().optional(),
      iptv_enable: z.boolean().optional(),
      support_tag_802_1q: z.boolean().optional(),
    })
    .optional(),
});

export const iptvViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  iptvEnabled: z.boolean().nullable(),
  mode: z.string().nullable(),
  vlanId: z.string().nullable(),
  vlanPriority: z.string().nullable(),
  portMode: z.string().nullable(),
  // Internet VLAN (802.1Q tag): the Deco says whether it can.
  vlanEnabled: z.boolean().nullable(),
  vlanSupported: z.boolean().nullable(),
  readOnlyReason: z.string(),
});
export type IptvView = z.infer<typeof iptvViewSchema>;
