import { z } from "zod";

// `result` of DEVICE_LIST_GET (0x400F). Only the fields the panel reads so far
// are named; everything else survives (`looseObject`) for read-modify-write.
export const deviceListResultSchema = z.looseObject({
  device_list: z.array(
    z.looseObject({
      role: z.string().optional(), // "master" | "slave"
      software_ver: z.string().optional(), // "1.8.2 Build 20251027 Rel. 36869"
    }),
  ),
});

export type DeviceListResult = z.infer<typeof deviceListResultSchema>;
