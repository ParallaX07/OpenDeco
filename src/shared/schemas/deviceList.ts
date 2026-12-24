import { z } from "zod";

// `result` of DEVICE_LIST_GET (0x400F). Only the fields the panel reads so far
// are named; everything else survives (`looseObject`) for read-modify-write.
export const deviceListResultSchema = z.looseObject({
  device_list: z.array(
    z.looseObject({
      device_id: z.string().optional(),
      nickname: z.string().optional(), // preset room key on the test M4, or "custom"
      custom_nickname: z.string().optional(), // base64, only with nickname "custom"
      role: z.string().optional(), // "master" | "slave"
      device_model: z.string().optional(),
      ip: z.string().optional(),
      mac: z.string().optional(),
      bssid_2g: z.string().optional(),
      bssid_5g: z.string().optional(),
      group_status: z.string().optional(), // "connected" | ...
      inet_status: z.string().optional(),
      // The app's offline-cause enum ("well", "unplugged", "weak", ...; docs/protocol/diagnostics.md 1.3).
      inet_error_msg: z.string().optional(),
      // The WAN or backhaul port negotiated below expectations (diagnostics.md 1.4).
      speed_diagnose: z.boolean().optional(),
      connection_type: z.array(z.string()).optional(), // satellite backhaul: ["wired"] | ["band5"] | ["band2_4"]
      signal_level: z
        .looseObject({ band5: z.string().optional(), band2_4: z.string().optional() })
        .optional(),
      software_ver: z.string().optional(), // "1.8.2 Build 20251027 Rel. 36869"
    }),
  ),
});

export type DeviceListResult = z.infer<typeof deviceListResultSchema>;
