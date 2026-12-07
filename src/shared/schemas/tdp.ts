import { z } from "zod";

// The `result` object of a TDP discovery reply (UDP 20002). Only the fields the
// panel reads are named; the rest survives (`looseObject`).
export const tdpResultSchema = z.looseObject({
  device_model: z.string().optional(),
  role: z.string().optional(),
  tmp_port: z.array(z.number()).optional(),
  need_account_digest: z.boolean().optional(),
  banner_type: z.number().optional(),
  ssh_banner_type: z.number().optional(),
  // Present on TLS-capable Decos. `pake` or `noc` means TLS only (no SSH).
  tpap: z
    .looseObject({
      port: z.number().optional(),
      pake: z.unknown().optional(),
      noc: z.unknown().optional(),
    })
    .nullish(),
});

export type TdpResult = z.infer<typeof tdpResultSchema>;
