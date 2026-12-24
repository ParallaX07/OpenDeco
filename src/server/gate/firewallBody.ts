// IPV6_FIREWALL_LIST_ADD (0x4231) and _REMOVE (0x4232): each body is one whole template
// (docs/protocol/ipv6.md). The m4-verified grade covers these alone: one TCP rule per add, one id
// per remove (jobs 129-130). `udp` and `all` never ran on the M4, so they are refused. Pure.

import { z } from "zod";
import { isV6 } from "../../shared/ipv6Addr.ts";
import { FIREWALL_PROTOCOLS } from "../../shared/schemas/ipv6.ts";

const addParams = z.strictObject({
  firewall_list: z.tuple([
    z.strictObject({
      ip: z.string().refine(isV6),
      port: z.int().min(1).max(65535),
      protocol: z.enum(FIREWALL_PROTOCOLS),
      name: z.base64().min(1),
    }),
  ]),
});
const removeParams = z.strictObject({
  firewall_list: z.tuple([z.strictObject({ id: z.string().min(1) })]),
});

export const firewallAddProblem = (params: unknown): string | null =>
  addParams.safeParse(params).success ? null : "not one whole TCP rule";
export const firewallRemoveProblem = (params: unknown): string | null =>
  removeParams.safeParse(params).success ? null : "not exactly one rule id";
