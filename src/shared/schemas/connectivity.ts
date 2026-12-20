import { z } from "zod";

// The connectivity check (server/features/connectivity): the Deco's own view of
// the WAN plus two probes from the panel host. Shared by the automatic rollback
// after an Internet Connection write and by Network Diagnostics.
export const CONNECTIVITY_STEPS = ["deco_internet", "wan_address", "gateway_ping", "dns"] as const;
export type ConnectivityStepName = (typeof CONNECTIVITY_STEPS)[number];

// pass | warn (a result that must not fail the check) | fail | skipped (nothing
// to test, or the host cannot test it) | unknown (could not tell: the Deco was
// not asked, or did not answer; never counts as a failure).
export const connectivityStepSchema = z.object({
  step: z.enum(CONNECTIVITY_STEPS),
  status: z.enum(["pass", "warn", "fail", "skipped", "unknown"]),
  // Plain text for the screen. Never a credential.
  detail: z.string(),
});
export type ConnectivityStep = z.infer<typeof connectivityStepSchema>;

export const connectivityResultSchema = z.object({
  // UTC epoch ms.
  checkedAt: z.number().int(),
  // When the check began (a rollback watch stamps it): its Deco read can be that old.
  startedAt: z.number().int().optional(),
  // No step failed (warnings, skips and unknowns do not count).
  ok: z.boolean(),
  steps: z.array(connectivityStepSchema),
});
export type ConnectivityResult = z.infer<typeof connectivityResultSchema>;
