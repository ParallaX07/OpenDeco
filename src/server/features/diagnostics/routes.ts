// POST /api/diagnostics/run and GET /api/clients/:mac/diagnosis. Read-only: the
// service reads through the read layer and probes from this host; nothing here
// touches the router directly or writes to it.

import type { Hono } from "hono";
import {
  clientDiagnosisSchema,
  diagnosticsResultSchema,
} from "../../../shared/schemas/diagnostics.ts";
import { ReadsUnavailableError, unavailableBody } from "../reads.ts";
import { DiagnosticsTooSoonError, type Diagnostics } from "./diagnostics.ts";

export function mountDiagnosticsRoutes(app: Hono, deps: { diagnostics: Diagnostics }) {
  app.post("/api/diagnostics/run", async (c) => {
    try {
      return c.json(diagnosticsResultSchema.parse(await deps.diagnostics.run()));
    } catch (err) {
      if (err instanceof DiagnosticsTooSoonError) {
        return c.json({ error: err.message, retryAt: err.retryAt }, 429);
      }
      throw err;
    }
  });

  app.get("/api/clients/:mac/diagnosis", async (c) => {
    try {
      const out = await deps.diagnostics.clientDiagnosis(c.req.param("mac"));
      return out ? c.json(clientDiagnosisSchema.parse(out)) : c.json({ error: "not found" }, 404);
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  });
}
