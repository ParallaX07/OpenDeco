// /api/qos: the bandwidth view and its write (202 with the job id).

import type { Hono } from "hono";
import { bandwidthRequestSchema, qosViewSchema } from "../../../shared/schemas/qos.ts";
import { respond, startedResponse } from "../respond.ts";
import { loadQos, setBandwidth, type Deps } from "./qos.ts";
import { forScreen } from "../reads.ts";

export function mountQosRoutes(app: Hono, deps: Deps): void {
  app.get("/api/qos", (c) =>
    respond(c, async () => c.json(qosViewSchema.parse(await loadQos(forScreen(deps.reads))))),
  );
  app.post("/api/qos/bandwidth", async (c) => {
    const parsed = bandwidthRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    return respond(c, async () => startedResponse(c, await setBandwidth(deps, parsed.data)));
  });
}
