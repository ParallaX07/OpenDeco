import { z } from "zod";
import { jobStartedSchema } from "./ipv6.ts";

// Advanced -> WAN Port (docs/protocol/wan.md section 3). Read 0x4242, write
// 0x4243 (app-derived (3.10.795), never run on any Deco). The only port the panel
// ever pins is the one the Deco says is linked: any other port would make the
// Deco treat the modem's port as LAN.
export const WAN_PORT_CONFIRM = "wan-port";
export const WAN_PORT_MODES = ["auto", "fixed"] as const;

export const wanPortReadSchema = z.looseObject({
  fixed_wan_port: z.number().optional(), // -1: none fixed
  type: z.string().optional(), // "auto" | "fixed"
  linked_port: z.number().optional(),
  port_list: z
    .array(
      z.looseObject({
        port: z.number(),
        is_iptv: z.boolean().optional(),
        ethernet_physical_speed: z.number().optional(),
      }),
    )
    .optional(),
});

export const wanPortSaveRequestSchema = z
  .object({
    mode: z.enum(WAN_PORT_MODES),
    // Fixed only: must be the linked port (the server checks it against its own read).
    port: z.number().int().min(0).optional(),
    version: z.string(),
    confirm: z.string(),
  })
  .superRefine((v, ctx) => {
    if (v.mode === "fixed" && v.port === undefined) {
      ctx.addIssue({ code: "custom", path: ["port"], message: "Pick the port to fix" });
    }
    if (v.mode === "auto" && v.port !== undefined) {
      ctx.addIssue({ code: "custom", path: ["port"], message: "Auto takes no port" });
    }
  });
export type WanPortSaveRequest = z.infer<typeof wanPortSaveRequestSchema>;
export { jobStartedSchema };

// The app asks before turning Auto on while Internet Backup is on (docs/protocol/wan.md
// section 3). The panel cannot read that setting, so the warning always shows.
export const INTERNET_BACKUP_WARNING =
  "If Internet Backup is on, switching to Auto changes which port the Deco uses for the internet. Check Internet Backup in the Deco app first.";

export const wanPortViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  // "auto" while the Deco picks the WAN port itself.
  mode: z.string().nullable(),
  fixedPort: z.number().nullable(),
  linkedPort: z.number().nullable(),
  ports: z.array(
    z.object({ port: z.number(), isIptv: z.boolean(), speedMbps: z.number().nullable() }),
  ),
  writable: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  version: z.string(),
});
export type WanPortView = z.infer<typeof wanPortViewSchema>;
