// /api/optimization: the view (never scans), the scan and Optimize (a gate job, 202).

import type { Hono } from "hono";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import {
  optimizationViewSchema,
  optimizeRequestSchema,
  scanResponseSchema,
} from "../../../shared/schemas/optimization.ts";
import { forScreen, ReadsUnavailableError, unavailableBody } from "../reads.ts";
import { loadOptimization, optimize, scan, type Deps } from "./optimization.ts";

export function mountOptimizationRoutes(app: Hono, deps: Deps): void {
  app.get("/api/optimization", async (c) => {
    try {
      return c.json(
        optimizationViewSchema.parse(
          await loadOptimization({ ...deps, reads: forScreen(deps.reads) }),
        ),
      );
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  });

  app.post("/api/optimization/scan", async (c) => {
    const r = await scan(deps);
    if (r.ok) return c.json(scanResponseSchema.parse({ needOptimize: r.needOptimize }));
    return c.json({ error: r.error, reason: r.reason }, 409);
  });

  app.post("/api/optimization/optimize", async (c) => {
    const parsed = optimizeRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "invalid request" }, 400);
    const r = await optimize(deps, parsed.data.confirm);
    if (r.ok) {
      const { jobId, jobIds, warning } = r;
      return c.json(jobStartedSchema.parse({ jobId, jobIds, warning }), 202);
    }
    return c.json({ error: r.error, reason: r.reason }, r.kind === "invalid" ? 400 : 409);
  });
}
