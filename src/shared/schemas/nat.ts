import { z } from "zod";
import { readMetaSchema } from "./clients.ts";
import { jobStartedSchema } from "./ipv6.ts";

// More -> Advanced -> NAT Forwarding (UPNP, SIP ALG) and DDNS (docs/protocol/lan.md sections 2-4).
// Reads: 0x424A and 0x421D are `{enable}`; 0x40D0 is `{ddns_enable, ddns_info, ap_changed}` and its
// ddns_info may carry the provider's username and password (base64): the panel never returns them.
export { jobStartedSchema };

// Whether a change would be accepted now, and why not (a write below m4-verified is refused).
export const writableSchema = z.object({ ok: z.boolean(), reason: z.string().nullable() });
export type Writable = z.infer<typeof writableSchema>;

export const enableReadSchema = z.looseObject({ enable: z.boolean() });

export const switchViewSchema = readMetaSchema.extend({
  enabled: z.boolean(),
  writable: writableSchema,
});
export type SwitchView = z.infer<typeof switchViewSchema>;
export const switchSaveRequestSchema = z.object({ enable: z.boolean() });
export type SwitchSaveRequest = z.infer<typeof switchSaveRequestSchema>;

export const ddnsReadSchema = z.looseObject({
  ddns_enable: z.boolean().optional(),
  ddns_info: z
    .looseObject({
      mode: z.string().optional(),
      connection_status: z.string().optional(),
      domain_name: z.string().optional(),
    })
    .optional(),
});

// Provider, domain and status only. Never the account.
export const ddnsViewSchema = readMetaSchema.extend({
  enabled: z.boolean(),
  provider: z.string().nullable(),
  domain: z.string().nullable(),
  status: z.string().nullable(),
  writable: writableSchema,
});
export type DdnsView = z.infer<typeof ddnsViewSchema>;
// Turn-off only: no field, so no provider body can be sent through the API.
export const ddnsOffRequestSchema = z.object({}).strict();

export const DDNS_PROVIDER_LABELS: Record<string, string> = {
  tp_link: "TP-Link",
  no_ip: "No-IP",
  dynamic: "DynDNS",
};
