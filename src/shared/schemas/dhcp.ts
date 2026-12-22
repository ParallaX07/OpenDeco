import { z } from "zod";
import { ipv4ToInt } from "../ipv4.ts";
import { DHCP_MIN_SPAN, dnsProblem, isCanonicalIpv4 } from "../lanRules.ts";
import { readMetaSchema } from "./clients.ts";
import { jobStartedSchema } from "./ipv6.ts";
import { writableSchema } from "./nat.ts";

// More -> Advanced -> DHCP Server (docs/protocol/lan.md section 6). Read 0x4213:
// {start_ip, end_ip, dns1, dns2, gateway, ip_amount_in_use} (no lease_time on the M4). Write 0x4214 is
// app-derived (3.10.795), never run on any Deco; Smart DHCP (0x4093) is read-only.
export const DHCP_CONFIRM = "dhcp";
export { jobStartedSchema };

export const dhcpReadSchema = z.looseObject({
  start_ip: z.string(),
  end_ip: z.string(),
  dns1: z.string().optional(),
  dns2: z.string().optional(),
  gateway: z.string().optional(),
  ip_amount_in_use: z.number().optional(),
});
export const smartDhcpReadSchema = z.looseObject({ enable: z.boolean() });

// The four fields the screen edits. Empty DNS = automatic.
export const dhcpFieldsSchema = z
  .object({
    startIp: z.string().trim(),
    endIp: z.string().trim(),
    dns1: z.string().trim(),
    dns2: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    for (const k of ["startIp", "endIp"] as const) {
      if (!isCanonicalIpv4(v[k])) {
        ctx.addIssue({ code: "custom", path: [k], message: "Enter a valid IPv4 address" });
      }
    }
    for (const k of ["dns1", "dns2"] as const) {
      const why = dnsProblem(v[k]);
      if (why) ctx.addIssue({ code: "custom", path: [k], message: why });
    }
    if (v.dns1 === "" && v.dns2 !== "") {
      ctx.addIssue({
        code: "custom",
        path: ["dns2"],
        message: "Set the Primary DNS before the Secondary DNS",
      });
    }
    const s = ipv4ToInt(v.startIp);
    const e = ipv4ToInt(v.endIp);
    if (s !== null && e !== null) {
      if (s > e) {
        ctx.addIssue({
          code: "custom",
          path: ["endIp"],
          message: "The Start IP cannot be greater than the End IP",
        });
      } else if (e - s < DHCP_MIN_SPAN) {
        ctx.addIssue({
          code: "custom",
          path: ["endIp"],
          message: `The End IP must be at least ${DHCP_MIN_SPAN} addresses after the Start IP`,
        });
      }
    }
  });
export type DhcpFields = z.infer<typeof dhcpFieldsSchema>;

export const dhcpSaveRequestSchema = z.object({
  settings: dhcpFieldsSchema,
  version: z.string(),
  confirm: z.string(),
});
export type DhcpSaveRequest = z.infer<typeof dhcpSaveRequestSchema>;

export const dhcpViewSchema = readMetaSchema.extend({
  settings: z.object({
    startIp: z.string(),
    endIp: z.string(),
    dns1: z.string(),
    dns2: z.string(),
  }),
  gateway: z.string().nullable(),
  inUse: z.number().nullable(),
  lan: z.object({ ip: z.string(), mask: z.string() }).nullable(),
  // Addresses the pool must keep (reservations, this computer, the Deco units), each on the side of the pool it must stay on. Null when they
  // could not all be read: a change is then refused.
  keep: z
    .array(z.object({ ip: z.string(), why: z.string(), side: z.enum(["inside", "outside"]) }))
    .nullable(),
  smart: z.object({ enabled: z.boolean().nullable(), note: z.string() }),
  // Current DHCP clients (the Deco gives no expiry). Null when the read failed.
  leases: z
    .array(
      z.object({
        mac: z.string(),
        ip: z.string(),
        name: z.string().nullable(),
        // The MAC as the client list writes it, for the link; null when not listed there.
        clientMac: z.string().nullable(),
        // This device's reserved address, if it has one.
        reservedIp: z.string().nullable(),
      }),
    )
    .nullable(),
  // False: the reservation list could not be read, so no device is marked Reserved.
  reservationsRead: z.boolean(),
  writable: writableSchema,
  version: z.string(),
});
export type DhcpView = z.infer<typeof dhcpViewSchema>;
