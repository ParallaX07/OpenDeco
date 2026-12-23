// /api/report: the Monthly Report (read on demand) and its on/off switch.

import type { Hono } from "hono";
import { reportSettingRequestSchema, reportViewSchema } from "../../../shared/schemas/report.ts";
import { respond, startedResponse } from "../respond.ts";
import { loadReport, setReportEnabled, type Deps } from "./report.ts";
import { forScreen } from "../reads.ts";

export function mountReportRoutes(app: Hono, deps: Deps): void {
  app.get("/api/report", (c) =>
    respond(c, async () => {
      const refresh = c.req.query("refresh") === "1";
      return c.json(reportViewSchema.parse(await loadReport(forScreen(deps.reads), { refresh })));
    }),
  );
  app.post("/api/report/setting", async (c) => {
    const parsed = reportSettingRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) return c.json({ error: "invalid request" }, 400);
    return respond(c, async () => startedResponse(c, await setReportEnabled(deps, parsed.data)));
  });
}
