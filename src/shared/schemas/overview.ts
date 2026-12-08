import { z } from "zod";
import { readMetaSchema } from "./clients.ts";

export const nodeBackhaulSchema = z.object({
  type: z.enum(["wired", "wireless", "unknown"]),
  band: z.enum(["2.4", "5"]).nullable(),
  // Bars 0-4, wireless backhaul only.
  signalLevel: z.number().nullable(),
});

export const nodeViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.enum(["main", "satellite"]),
  model: z.string().nullable(),
  firmware: z.string().nullable(),
  mac: z.string().nullable(),
  ip: z.string().nullable(),
  online: z.boolean(),
  // null on the main node (it has no backhaul to another Deco).
  backhaul: nodeBackhaulSchema.nullable(),
  clientCount: z.number().int(),
  downKBps: z.number().nullable(),
  upKBps: z.number().nullable(),
});
export type NodeView = z.infer<typeof nodeViewSchema>;

export const overviewViewSchema = readMetaSchema.extend({
  internet: z.object({
    status: z.enum(["online", "offline", "unknown"]),
    cablePlugged: z.boolean().nullable(),
    connectType: z.string().nullable(),
  }),
  // The real WAN IP; masking is a UI default.
  wan: z.object({ ip: z.string().nullable(), type: z.string().nullable() }),
  nodes: z.array(nodeViewSchema),
  clients: z.object({ online: z.number().int(), total: z.number().int() }),
  // Sum over online clients; null when the speed read is missing.
  speed: z.object({ downKBps: z.number(), upKBps: z.number() }).nullable(),
});
export type OverviewView = z.infer<typeof overviewViewSchema>;
