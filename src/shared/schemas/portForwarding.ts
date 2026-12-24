import { z } from "zod";
import { ipv4ToInt } from "../ipv4.ts";
import { readMetaSchema } from "./clients.ts";
import { writableSchema } from "./nat.ts";

// More -> Advanced -> NAT Forwarding -> Port Forwarding (docs/protocol/lan.md section 1).
// Read 0x40B0: {port_forwarding_list_max_count, port_forwarding_list:[{port_forwarding_id,
// service_type, service_name (base64), protocol, external_port, internal_ip, internal_port}]}.
// The list has no `enable` key: a rule is deleted, not paused.
export const PF_PROTOCOLS = ["all", "tcp", "udp"] as const;
export type PfProtocol = (typeof PF_PROTOCOLS)[number];
export const PF_PROTOCOL_LABELS: Record<PfProtocol, string> = {
  all: "TCP & UDP",
  tcp: "TCP",
  udp: "UDP",
};
// The app's own limit on the service name (PortForwardingAddFragment).
export const PF_NAME_MAX = 32;
// The app's default when the read has no `port_forwarding_list_max_count`.
export const PF_DEFAULT_MAX = 16;

export const pfItemSchema = z.looseObject({
  port_forwarding_id: z.union([z.string(), z.number()]),
  service_type: z.string().optional(),
  service_name: z.string().optional(),
  protocol: z.string().optional(),
  external_port: z.union([z.string(), z.number()]).optional(),
  internal_ip: z.string().optional(),
  internal_port: z.union([z.string(), z.number()]).optional(),
});
export const pfListReadSchema = z.looseObject({
  port_forwarding_list_max_count: z.number().optional(),
  port_forwarding_list: z.array(pfItemSchema).default([]),
});

export type PortRange = { from: number; to: number };

// "N" or "A-B" with 1 <= A <= B <= 65535 and no leading zero (the app's rule J4); null otherwise.
export function parsePorts(text: string): PortRange | null {
  const m = /^([1-9]\d{0,4})(?:-([1-9]\d{0,4}))?$/.exec(text.trim());
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] === undefined ? from : Number(m[2]);
  return from <= to && to <= 65535 ? { from, to } : null;
}
export const portText = (r: PortRange) => (r.from === r.to ? `${r.from}` : `${r.from}-${r.to}`);
export const rangeSize = (r: PortRange) => r.to - r.from + 1;

export const pfFieldsSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Enter a service name")
      .max(PF_NAME_MAX, `The name can be up to ${PF_NAME_MAX} characters`),
    protocol: z.enum(PF_PROTOCOLS),
    externalPort: z.string().trim(),
    internalIp: z.string().trim(),
    // Empty = the same as the external port.
    internalPort: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    const ext = parsePorts(v.externalPort);
    if (!ext) {
      ctx.addIssue({
        code: "custom",
        path: ["externalPort"],
        message: "External port: enter 1-65535, or a range like 8000-8010",
      });
    }
    const int = v.internalPort === "" ? ext : parsePorts(v.internalPort);
    if (!int) {
      ctx.addIssue({
        code: "custom",
        path: ["internalPort"],
        message: "Internal port: enter 1-65535, or a range like 8000-8010",
      });
    } else if (ext && rangeSize(int) !== rangeSize(ext)) {
      ctx.addIssue({
        code: "custom",
        path: ["internalPort"],
        message: "The internal and external ports must cover the same number of ports",
      });
    }
    if (ipv4ToInt(v.internalIp) === null) {
      ctx.addIssue({
        code: "custom",
        path: ["internalIp"],
        message: "Enter a valid IPv4 address",
      });
    }
  });
export type PfFields = z.infer<typeof pfFieldsSchema>;

export const pfAddRequestSchema = pfFieldsSchema;
export const pfEditRequestSchema = z.intersection(
  pfFieldsSchema,
  z.object({ id: z.string().min(1) }),
);
export const pfRemoveRequestSchema = z.object({ id: z.string().min(1) });
export type PfEditRequest = z.infer<typeof pfEditRequestSchema>;

export const portForwardingViewSchema = readMetaSchema.extend({
  maxCount: z.number(),
  lan: z.object({ ip: z.string(), mask: z.string() }).nullable(),
  rules: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      protocol: z.string(),
      externalPort: z.string(),
      internalIp: z.string(),
      internalPort: z.string(),
    }),
  ),
  writable: writableSchema,
});
export type PortForwardingView = z.infer<typeof portForwardingViewSchema>;
