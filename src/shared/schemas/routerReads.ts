import { z } from "zod";

// `result` bodies of the overview and client reads. Only the fields the panel
// reads are named; `looseObject` keeps every other key (read-modify-write
// safe). Field meanings: docs/protocol and the redacted fixtures
// (0x4012, 0x4014, 0x400c, 0x4004, 0x422f), after Atlantis / deco-local.

const linkedDeviceInfo = z.looseObject({
  device_id: z.string().optional(),
  connection_type: z.array(z.string()).optional(), // ["band5"] | ["band2_4"] | ["wired"]
  signal_level: z
    .looseObject({ band5: z.number().optional(), band2_4: z.number().optional() })
    .optional(),
  signal_strength: z
    .looseObject({ band5: z.number().optional(), band2_4: z.number().optional() })
    .optional(),
});

export const clientListResultSchema = z.looseObject({
  client_list: z.array(
    z.looseObject({
      mac: z.string(),
      name: z.string().optional(), // base64
      client_type: z.string().optional(),
      wire_type: z.string().optional(), // "wired" | "wireless" | "unknown"
      interface: z.string().optional(), // "main" | "guest" | ...
      ip: z.string().optional(),
      online: z.boolean().optional(),
      linked_device_info: linkedDeviceInfo.optional(),
    }),
  ),
});

// KB/s as the app shows them.
export const clientListSpeedResultSchema = z.looseObject({
  client_list_speed: z.array(
    z.looseObject({
      mac: z.string(),
      down_speed: z.number().optional(),
      up_speed: z.number().optional(),
    }),
  ),
});

export const deviceListSpeedResultSchema = z.looseObject({
  device_list_speed: z.array(
    z.looseObject({
      device_id: z.string(),
      down_speed: z.number().optional(),
      up_speed: z.number().optional(),
    }),
  ),
});

const ipInfo = z.looseObject({
  ip: z.string().optional(),
  mask: z.string().optional(),
  gateway: z.string().optional(),
});

export const internetResultSchema = z.looseObject({
  link_status: z.string().optional(), // "plugged" | "unplugged"
  // Status only (the settings are IPV6_GET). Same fields as `ipv4`.
  ipv6: z
    .looseObject({
      connect_type: z.string().optional(),
      inet_status: z.string().optional(),
      ip_info: z.looseObject({ ip: z.string().optional() }).optional(),
    })
    .optional(),
  ipv4: z
    .looseObject({
      connect_type: z.string().optional(),
      dial_status: z.string().optional(),
      inet_status: z.string().optional(), // "online" | "offline"
      error_code: z.number().optional(),
      ip_info: ipInfo.optional(),
    })
    .optional(),
});

export const ipv4ResultSchema = z.looseObject({
  wan: z.looseObject({ dial_type: z.string().optional(), ip_info: ipInfo.optional() }).optional(),
});
