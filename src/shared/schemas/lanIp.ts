import { z } from "zod";
import { LAN_MASKS, lanIpProblem } from "../lanRules.ts";
import { readMetaSchema } from "./clients.ts";
import { jobStartedSchema } from "./ipv6.ts";
import { writableSchema } from "./nat.ts";

// More -> Advanced -> LAN IP (docs/protocol/lan.md section 8). Read 0x4211: {lan_ip:{ip,mask},
// dns_server_ip:[..], wan_ip:[..]}. Write 0x4212 {lan_ip:{ip, mask}} is app-derived (3.10.795), never
// run on any Deco, and the most dangerous write of the panel: every device gets a new address.
export const LAN_IP_CONFIRM = "lan-ip";
export { jobStartedSchema };

export const lanIpFieldsSchema = z
  .object({ ip: z.string().trim(), mask: z.enum(LAN_MASKS) })
  .superRefine((v, ctx) => {
    const why = lanIpProblem(v.ip, v.mask);
    if (why) ctx.addIssue({ code: "custom", path: ["ip"], message: why });
  });
export type LanIpFields = z.infer<typeof lanIpFieldsSchema>;

export const lanIpSaveRequestSchema = z.object({
  settings: lanIpFieldsSchema,
  version: z.string(),
  confirm: z.string(),
});
export type LanIpSaveRequest = z.infer<typeof lanIpSaveRequestSchema>;

export const lanIpViewSchema = readMetaSchema.extend({
  ip: z.string(),
  mask: z.string(),
  masks: z.array(z.string()),
  // Internet-side addresses the new network must not contain (the WAN IP, the DNS servers).
  avoid: z.array(z.string()).nullable(),
  // What a change touches, so the screen can say it before the user types the word.
  reservedIps: z.array(z.string()).nullable(),
  pool: z.object({ start: z.string(), end: z.string() }).nullable(),
  hostIps: z.array(z.string()),
  portForwardCount: z.number().nullable(),
  routeCount: z.number().nullable(),
  writable: writableSchema,
  version: z.string(),
});
export type LanIpView = z.infer<typeof lanIpViewSchema>;
