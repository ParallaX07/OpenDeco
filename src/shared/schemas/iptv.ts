import { z } from "zod";
import { jobStartedSchema } from "./ipv6.ts";

// Advanced -> IPTV/VLAN (docs/protocol/wan.md section 4). 0x4224 (IPTV) and 0x420D
// (VLAN) are the reads. The M4's app writes this screen with VLAN_SET 0x420E, never
// IPTV_SET 0x4225 (the panel never sends it). The ids and priority are strings on
// the wire in the IPTV read; the app's VLAN model writes integers.
// ceiling: the panel only writes the app's own "off" body (a write-back of the
// current off state, or switching IPTV/VLAN off). The "on" form is not built:
// wan.md gives the keys but not the ISP-preset rules that choose them, and our
// ISP needs no VLAN. Revisit when a user needs a VLAN and a preset list is read.
export const IPTV_CONFIRM = "iptv";

export const iptvReadSchema = z.looseObject({
  enable: z.boolean().optional(),
  type: z.string().optional(),
  vlan_id: z.union([z.string(), z.number()]).optional(),
  vlan_priority: z.union([z.string(), z.number()]).optional(),
  iptv_port: z.looseObject({ port_mode: z.string().optional() }).optional(),
});
const vlanNumber = z.union([z.string(), z.number()]).optional().catch(undefined);
export const vlanReadSchema = z.looseObject({
  vlan: z
    .looseObject({
      enable: z.boolean().optional(),
      iptv_enable: z.boolean().optional(),
      support_tag_802_1q: z.boolean().optional(),
      isp_name: z.string().optional().catch(undefined), // base64
      iptv_mode: z.string().optional().catch(undefined),
      id: vlanNumber,
      priority: vlanNumber,
      iptv_id: vlanNumber,
      iptv_priority: vlanNumber,
      iptv_port: z.looseObject({ port_mode: z.string().optional() }).optional(),
    })
    .optional(),
});

export const iptvSaveRequestSchema = z.object({
  action: z.literal("off"),
  version: z.string(),
  confirm: z.string(),
});
export type IptvSaveRequest = z.infer<typeof iptvSaveRequestSchema>;
export { jobStartedSchema };

export const iptvViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  iptvEnabled: z.boolean().nullable(),
  mode: z.string().nullable(),
  vlanId: z.string().nullable(),
  vlanPriority: z.string().nullable(),
  portMode: z.string().nullable(),
  // Internet VLAN (802.1Q tag): the Deco says whether it can.
  vlanEnabled: z.boolean().nullable(),
  vlanSupported: z.boolean().nullable(),
  // The VLAN read's own IPTV switch (what the off body switches).
  vlanIptvEnabled: z.boolean().nullable(),
  // The VLAN read's own profile and numbers, as the app's screen shows them. The test M4 reports none
  // of them while IPTV/VLAN is off.
  profile: z.string().nullable(),
  iptvMode: z.string().nullable(),
  internetVlanId: z.string().nullable(),
  internetVlanPriority: z.string().nullable(),
  iptvVlanId: z.string().nullable(),
  iptvVlanPriority: z.string().nullable(),
  // Whether the off body can be built from the read, and whether it would be accepted.
  canWriteOff: z.boolean(),
  writable: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  version: z.string(),
});
export type IptvView = z.infer<typeof iptvViewSchema>;
