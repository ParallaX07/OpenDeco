// POST /api/diagnostics/run and GET /api/clients/:mac/diagnosis. Read-only: the
// service reads through the read layer and probes from this host; nothing here
// touches the router directly or writes to it.

import type { Hono } from "hono";
import { z } from "zod";
import {
  clientDiagnosisSchema,
  diagnosticsResultSchema,
  historyResultSchema,
} from "../../../shared/schemas/diagnostics.ts";
import type { Db } from "../../db/client.ts";
import { limits } from "../../limits.ts";
import { ReadsUnavailableError, unavailableBody } from "../reads.ts";
import { DiagnosticsTooSoonError, type Diagnostics } from "./diagnostics.ts";
import { readHistory } from "./history.ts";

const historyQuery = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
});

export function mountDiagnosticsRoutes(
  app: Hono,
  deps: { diagnostics: Diagnostics; db?: Db; now?: () => number },
) {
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

  const { db } = deps;
  if (db) {
    app.get("/api/diagnostics/history", (c) => {
      const q = historyQuery.safeParse(c.req.query());
      if (!q.success) return c.json({ error: "from and to are epoch milliseconds" }, 400);
      const now = (deps.now ?? Date.now)();
      const to = q.data.to ?? now;
      const from = q.data.from ?? to - limits.diagHistoryDefaultRangeMs;
      if (from >= to) return c.json({ error: "from must be before to" }, 400);
      if (to - from > limits.diagHistoryRetentionMs) {
        return c.json({ error: "range is longer than the history kept" }, 400);
      }
      return c.json(historyResultSchema.parse(readHistory(db, from, to, now)));
    });
  }
}
