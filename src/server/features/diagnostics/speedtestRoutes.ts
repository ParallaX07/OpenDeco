// POST /api/diagnostics/speedtest (run one) and GET (recent runs). Mounted only when the
// provider is on (SPEEDTEST_PROVIDER); otherwise these paths are 404. Behind the panel login.

import type { Hono } from "hono";
import { speedTestListSchema, speedTestResultSchema } from "../../../shared/schemas/diagnostics.ts";
import {
  SpeedTestBlockedError,
  SpeedTestBusyError,
  SpeedTestTooSoonError,
  type SpeedTest,
} from "./speedtest.ts";

export function mountSpeedTestRoutes(app: Hono, speedtest: SpeedTest) {
  app.get("/api/diagnostics/speedtest", (c) => c.json(speedTestListSchema.parse(speedtest.list())));

  app.post("/api/diagnostics/speedtest", async (c) => {
    try {
      return c.json(speedTestResultSchema.parse(await speedtest.run()));
    } catch (err) {
      if (err instanceof SpeedTestTooSoonError) {
        return c.json({ error: err.message, retryAt: err.retryAt }, 429);
      }
      if (err instanceof SpeedTestBusyError || err instanceof SpeedTestBlockedError)
        return c.json({ error: err.message }, 409);
      throw err;
    }
  });
}
