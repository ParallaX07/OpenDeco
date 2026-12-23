import { z } from "zod";
import { jobStartedSchema } from "./ipv6.ts";

// Advanced -> MAC Clone (docs/protocol/wan.md section 2). 0x4226 is `{enable}`
// (the on-read may add `clone_mode` and `mac`); 0x4293 lists the clients the
// app offers to copy a MAC from. Write 0x4227, app-derived (3.10.795): never run
// on any Deco.
export const MAC_CLONE_CONFIRM = "mac-clone";
export const MAC_CLONE_MODES = ["custom", "connected_device"] as const;
export type MacCloneMode = (typeof MAC_CLONE_MODES)[number];
export const MAC_CLONE_MODE_LABELS: Record<MacCloneMode, string> = {
  custom: "Custom MAC",
  connected_device: "Connected device",
};

export const macCloneReadSchema = z.looseObject({
  enable: z.boolean(),
  clone_mode: z.string().optional(),
  mac: z.string().optional(),
});
export const macCloneClientsSchema = z.looseObject({
  client_list: z.array(
    z.looseObject({
      mac: z.string(),
      name: z.string().optional(), // base64
      client_type: z.string().optional(),
    }),
  ),
});

// The wire format: upper-case hex with hyphens, as the 0x4293 list has it.
export const MAC_WIRE_RE = /^[0-9A-F]{2}(-[0-9A-F]{2}){5}$/;
export const normalizeMac = (v: string) => v.trim().replaceAll(":", "-").toUpperCase();

// The app's own rule (yi.b.o): a unicast MAC, not all-zero, not all-FF. Takes a
// normalised MAC; null = fine.
export function macCloneProblem(mac: string): string | null {
  if (!MAC_WIRE_RE.test(mac)) return "Enter the MAC as six hex pairs, like AA-BB-CC-DD-EE-FF";
  const octets = mac.split("-").map((h) => Number.parseInt(h, 16));
  if (octets.every((o) => o === 0)) return "The MAC cannot be all zeros";
  if (octets.every((o) => o === 0xff)) return "The MAC cannot be the broadcast address";
  if (octets[0]! & 1) return "The MAC must be a unicast address (the first byte must be even)";
  return null;
}

export const macCloneSettingsSchema = z
  .object({
    enable: z.boolean(),
    cloneMode: z.enum(MAC_CLONE_MODES),
    mac: z.string(),
  })
  .superRefine((v, ctx) => {
    if (!v.enable) return;
    const why = macCloneProblem(normalizeMac(v.mac));
    if (why) ctx.addIssue({ code: "custom", path: ["mac"], message: why });
  });
export type MacCloneSettings = z.infer<typeof macCloneSettingsSchema>;

export const macCloneSaveRequestSchema = z.object({
  settings: macCloneSettingsSchema,
  version: z.string(),
  confirm: z.string(),
});
export type MacCloneSaveRequest = z.infer<typeof macCloneSaveRequestSchema>;
export { jobStartedSchema };

export const macCloneViewSchema = z.object({
  readAt: z.number().int(),
  stale: z.boolean(),
  refreshing: z.boolean().optional(),
  enabled: z.boolean(),
  // Only when the Deco reports them while on.
  cloneMode: z.string().nullable(),
  mac: z.string().nullable(),
  // The devices the app would offer; null when that read failed.
  devices: z.array(z.object({ mac: z.string(), name: z.string() })).nullable(),
  // Whether a change would be accepted now, and why not.
  writable: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
  version: z.string(),
});
export type MacCloneView = z.infer<typeof macCloneViewSchema>;
