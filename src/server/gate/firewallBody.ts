// IPV6_FIREWALL_LIST_ADD (0x4231), _MODIFY (0x4233) and _REMOVE (0x4232): each body is one whole
// template (docs/protocol/ipv6.md, wan.md section 6): one rule per add, graded per protocol; one
// whole rule with its id per modify; one id per remove. Pure.

import { z } from "zod";
import type { Grade } from "../deco/registry.ts";
import { isV6 } from "../../shared/ipv6Addr.ts";
import { FIREWALL_PROTOCOLS, type FirewallProtocol } from "../../shared/schemas/ipv6.ts";

export const FIREWALL_PROTOCOL_GRADES: Readonly<Record<FirewallProtocol, Grade>> = {
  tcp: "m4-verified", // jobs 129-130, 2026-12-24
  udp: "m4-verified", // jobs 131-132
  all: "m4-verified", // jobs 133-134
};

const rule = z.strictObject({
  ip: z.string().refine(isV6),
  port: z.int().min(1).max(65535),
  protocol: z.enum(FIREWALL_PROTOCOLS),
  name: z.base64().min(1),
});
const addParams = z.strictObject({ firewall_list: z.tuple([rule]) });
const modifyParams = z.strictObject({
  firewall_list: z.tuple([rule.extend({ id: z.string().min(1) })]),
});
const removeParams = z.strictObject({
  firewall_list: z.tuple([z.strictObject({ id: z.string().min(1) })]),
});

export const firewallAddProblem = (params: unknown): string | null =>
  addParams.safeParse(params).success ? null : "not one whole rule";
// Only for params that firewallAddProblem passed.
export const firewallAddShape = (params: unknown): FirewallProtocol =>
  addParams.parse(params).firewall_list[0].protocol;
export const firewallModifyProblem = (params: unknown): string | null =>
  modifyParams.safeParse(params).success ? null : "not one whole rule with its id";
export const firewallRemoveProblem = (params: unknown): string | null =>
  removeParams.safeParse(params).success ? null : "not exactly one rule id";
