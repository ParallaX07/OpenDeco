import { z } from "zod";
import { ipv4ToInt, maskPrefix } from "../ipv4.ts";
import { readMetaSchema } from "./clients.ts";
import { writableSchema } from "./nat.ts";

// More -> Advanced -> Static Routing (docs/protocol/lan.md section 5).
// Read 0x4294: {route_static_list:[{id, enable, name, ip, mask, gateway, interface}], max_count,
// interface:["lan"]}; 0x4298 lists the system routes (read-only).
export const ROUTE_NAME_MAX = 32;

export const routeItemSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  enable: z.boolean().optional(),
  name: z.string().optional(),
  ip: z.string().optional(),
  mask: z.string().optional(),
  gateway: z.string().optional(),
  interface: z.string().optional(),
});
export const routeListReadSchema = z.looseObject({
  route_static_list: z.array(routeItemSchema).default([]),
  max_count: z.number().optional(),
  interface: z.array(z.string()).optional(),
});
export const systemRoutesReadSchema = z.looseObject({
  route_system_list: z
    .array(
      z.looseObject({
        ip: z.string(),
        mask: z.string(),
        gateway: z.string(),
        interface: z.string().optional(),
      }),
    )
    .default([]),
});

export const routeFieldsSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Enter a name")
      .max(ROUTE_NAME_MAX, `The name can be up to ${ROUTE_NAME_MAX} characters`),
    ip: z.string().trim(),
    mask: z.string().trim(),
    gateway: z.string().trim(),
  })
  .superRefine((v, ctx) => {
    const ip = ipv4ToInt(v.ip);
    const mask = ipv4ToInt(v.mask);
    const gateway = ipv4ToInt(v.gateway);
    if (ip === null) {
      ctx.addIssue({ code: "custom", path: ["ip"], message: "Enter a valid destination network" });
    }
    if (mask === null || maskPrefix(mask) === null || mask === 0) {
      ctx.addIssue({ code: "custom", path: ["mask"], message: "Enter a valid subnet mask" });
    }
    if (gateway === null) {
      ctx.addIssue({ code: "custom", path: ["gateway"], message: "Enter a valid gateway address" });
    }
    if (ip !== null && mask !== null && maskPrefix(mask) !== null && (ip & mask) >>> 0 !== ip) {
      ctx.addIssue({
        code: "custom",
        path: ["ip"],
        message: "The destination must be a network address for this mask",
      });
    }
  });
export type RouteFields = z.infer<typeof routeFieldsSchema>;

export const routeAddRequestSchema = routeFieldsSchema;
export const routeEditRequestSchema = z.intersection(
  routeFieldsSchema,
  z.object({ id: z.string().min(1) }),
);
export const routeRemoveRequestSchema = z.object({ id: z.string().min(1) });

export const staticRoutesViewSchema = readMetaSchema.extend({
  maxCount: z.number().nullable(),
  lan: z.object({ ip: z.string(), mask: z.string() }).nullable(),
  routes: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      ip: z.string(),
      mask: z.string(),
      gateway: z.string(),
      interface: z.string(),
      enabled: z.boolean(),
    }),
  ),
  // The Deco's own routes, read-only. Null when that read failed.
  system: z
    .array(
      z.object({ ip: z.string(), mask: z.string(), gateway: z.string(), interface: z.string() }),
    )
    .nullable(),
  writable: writableSchema,
});
export type StaticRoutesView = z.infer<typeof staticRoutesViewSchema>;
