// The reply shapes the QoS and Monthly Report routes share.

import type { Context } from "hono";
import { jobStartedSchema } from "../../shared/schemas/ipv6.ts";
import type { Started } from "./ipv6/ipv6.ts";
import { ReadsUnavailableError, unavailableBody } from "./reads.ts";

export async function respond(c: Context, run: () => Promise<Response>) {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
    throw err;
  }
}

export function startedResponse(c: Context, r: Started) {
  if (r.ok) {
    return c.json(
      jobStartedSchema.parse({ jobId: r.jobId, jobIds: r.jobIds, warning: r.warning }),
      202,
    );
  }
  return c.json({ error: r.error, reason: r.reason }, r.kind === "invalid" ? 400 : 409);
}
