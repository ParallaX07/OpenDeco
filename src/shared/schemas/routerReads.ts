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
  // Most clients that can have priority on at once (16 on the M4).
  priority_count_max: z.number().optional(),
  client_list: z.array(
    z.looseObject({
      mac: z.string(),
      name: z.string().optional(), // base64
      client_type: z.string().optional(),
      wire_type: z.string().optional(), // "wired" | "wireless" | "unknown"
      interface: z.string().optional(), // "main" | "guest" | ...
      ip: z.string().optional(),
      online: z.boolean().optional(),
      enable_priority: z.boolean().optional(),
      remain_time: z.number().optional(),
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
  dns1: z.string().optional(),
  dns2: z.string().optional(),
});

export const internetResultSchema = z.looseObject({
  link_status: z.string().optional(), // "plugged" | "unplugged"
  // Status only (the settings are IPV6_GET). Same fields as `ipv4`.
  ipv6: z
    .looseObject({
      connect_type: z.string().optional(),
      inet_status: z.string().optional(),
      dial_status: z.string().optional(),
      error_code: z.number().optional(),
      ip_info: z.looseObject({ ip: z.string().optional() }).optional(),
    })
    .optional(),
  speed_diagnose: z.boolean().optional(),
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
  wan: z
    .looseObject({
      dial_type: z.string().optional(),
      mtu_size: z.number().optional(),
      ip_info: ipInfo.optional(),
    })
    .optional(),
  lan: z.looseObject({ ip_info: ipInfo.optional() }).optional(),
});

// 0x4094: wireless-backhaul satellites only (empty when every satellite is wired).
export const deviceSignalLevelListResultSchema = z.looseObject({
  device_list: z
    .array(
      z.looseObject({
        device_id: z.string(),
        signal_level: z.number().optional(),
        signal_strength: z.number().optional(), // dBm
      }),
    )
    .default([]),
});

// 0x4018. An empty list is {"client_list": [], ...} on TMP; some firmwares send
// {} (docs/protocol/clients.md), so every key defaults.
export const blockedListResultSchema = z.looseObject({
  client_list: z
    .array(
      z.looseObject({
        mac: z.string(),
        name: z.string().optional(), // base64
        client_type: z.string().optional(),
      }),
    )
    .default([]),
  max_count: z.number().optional(),
});

// 0x40C0. Entries carry no name: the app joins on the client list.
export const reservationListResultSchema = z.looseObject({
  reservation_list: z.array(z.looseObject({ mac: z.string(), ip: z.string() })).default([]),
  reservation_list_max_count: z.number().optional(),
});

// 0x4211 (the Deco's LAN address and mask) and 0x4213 (DHCP).
export const lanIpResultSchema = z.looseObject({
  lan_ip: z.looseObject({ ip: z.string(), mask: z.string() }),
  // The WAN side as the Deco reports it (docs/protocol/lan.md): a route may never cover these.
  dns_server_ip: z.array(z.string()).optional(),
  wan_ip: z.array(z.string()).optional(),
});
export const dhcpResultSchema = z.looseObject({
  start_ip: z.string().optional(),
  end_ip: z.string().optional(),
  gateway: z.string().optional(),
});

// 0x4219: client priority needs `has_set_bandwidth` (QoS), else -3501.
export const bandwidthResultSchema = z.looseObject({
  has_set_bandwidth: z.boolean().optional(),
  enable: z.boolean().optional(),
});

// 0x423D: current DHCP leases (mac, ip).
export const clientLeaseResultSchema = z.looseObject({
  client_lease: z.array(z.looseObject({ mac: z.string(), ip: z.string() })).default([]),
});

// CLIENT_ISOLATION_GET (0x4302).
export const clientIsolationResultSchema = z.looseObject({ enable: z.boolean() });
