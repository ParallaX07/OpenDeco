import { z } from "zod";

// Advanced -> MAC Clone: read-only (docs/protocol/wan.md section 2). 0x4226 is
// `{enable}`; 0x4293 lists the clients the app offers to copy a MAC from.
export const macCloneReadSchema = z.looseObject({ enable: z.boolean() });
export const macCloneClientsSchema = z.looseObject({
  client_list: z.array(
    z.looseObject({
      mac: z.string(),
      name: z.string().optional(), // base64
      client_type: z.string().optional(),
    }),
  ),
});

export const macCloneViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  enabled: z.boolean(),
  // The devices the app would offer; null when that read failed.
  devices: z.array(z.object({ mac: z.string(), name: z.string() })).nullable(),
  // Why nothing can be changed here.
  readOnlyReason: z.string(),
});
export type MacCloneView = z.infer<typeof macCloneViewSchema>;
