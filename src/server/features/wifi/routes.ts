// /api/wifi routes. Reads go through the read layer; writes through the gate
// (see wifi.ts). Only GET /api/wifi/passwords returns a password.

import type { Context, Hono } from "hono";
import type { z } from "zod";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import {
  ecoRequestSchema,
  ecoViewSchema,
  enabledRequestSchema,
  guestLimitRequestSchema,
  guestRequestSchema,
  iotRequestSchema,
  localAccessRequestSchema,
  mainRequestSchema,
  scheduleRequestSchema,
  wifiPasswordsSchema,
  wifiScheduleViewSchema,
  wifiSwitchViewSchema,
  wifiViewSchema,
  wpsRequestSchema,
  wpsViewSchema,
} from "../../../shared/schemas/wifi.ts";
import type { Gate } from "../../gate/jobs.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { forScreen, ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import {
  loadPasswords,
  loadScheduleView,
  loadSwitchView,
  loadWifi,
  saveBeamforming,
  saveFastRoaming,
  saveGuest,
  saveGuestLimit,
  saveIot,
  saveLocalAccess,
  saveMain,
  saveSchedule,
} from "./wifi.ts";
import { loadEco, saveEco } from "./eco.ts";
import { loadWps, saveWps } from "./wps.ts";

export function mountWifiRoutes(app: Hono, deps: { reads: Reads; gate: Pick<Gate, "submit"> }) {
  async function respond(c: Context, run: () => Promise<Response>) {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }
  async function post<S extends z.ZodType>(
    c: Context,
    schema: S,
    run: (req: z.infer<S>) => Promise<Started>,
  ) {
    const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    return respond(c, async () => {
      const r = await run(parsed.data);
      return r.ok
        ? c.json(
            jobStartedSchema.parse({ jobId: r.jobId, jobIds: r.jobIds, warning: r.warning }),
            202,
          )
        : c.json({ error: r.error, reason: r.reason }, r.kind === "invalid" ? 400 : 409);
    });
  }

  app.get("/api/wifi", (c) =>
    respond(c, async () => c.json(wifiViewSchema.parse(await loadWifi(forScreen(deps.reads))))),
  );
  app.get("/api/wifi/fast-roaming", (c) =>
    respond(c, async () =>
      c.json(
        wifiSwitchViewSchema.parse(await loadSwitchView(forScreen(deps.reads), "FAST_ROAMING_GET")),
      ),
    ),
  );
  app.get("/api/wifi/beamforming", (c) =>
    respond(c, async () =>
      c.json(
        wifiSwitchViewSchema.parse(await loadSwitchView(forScreen(deps.reads), "BEAMFORMING_GET")),
      ),
    ),
  );
  app.get("/api/wifi/schedule", (c) =>
    respond(c, async () =>
      c.json(wifiScheduleViewSchema.parse(await loadScheduleView(forScreen(deps.reads)))),
    ),
  );
  app.get("/api/wifi/passwords", (c) =>
    respond(c, async () => c.json(wifiPasswordsSchema.parse(await loadPasswords(deps.reads)))),
  );
  app.post("/api/wifi/guest", (c) => post(c, guestRequestSchema, (r) => saveGuest(deps, r)));
  app.post("/api/wifi/main", (c) => post(c, mainRequestSchema, (r) => saveMain(deps, r)));
  app.post("/api/wifi/fast-roaming", (c) =>
    post(c, enabledRequestSchema, (r) => saveFastRoaming(deps, r)),
  );
  app.post("/api/wifi/beamforming", (c) =>
    post(c, enabledRequestSchema, (r) => saveBeamforming(deps, r)),
  );
  app.post("/api/wifi/schedule", (c) =>
    post(c, scheduleRequestSchema, (r) => saveSchedule(deps, r)),
  );
  app.post("/api/wifi/guest/local-access", (c) =>
    post(c, localAccessRequestSchema, (r) => saveLocalAccess(deps, r)),
  );
  app.post("/api/wifi/guest/limit", (c) =>
    post(c, guestLimitRequestSchema, (r) => saveGuestLimit(deps, r)),
  );
  app.post("/api/wifi/iot", (c) => post(c, iotRequestSchema, (r) => saveIot(deps, r)));
  app.get("/api/wifi/eco", (c) =>
    respond(c, async () => c.json(ecoViewSchema.parse(await loadEco(forScreen(deps.reads))))),
  );
  app.post("/api/wifi/eco", (c) => post(c, ecoRequestSchema, (r) => saveEco(deps, r)));
  app.get("/api/wifi/wps", (c) =>
    respond(c, async () => c.json(wpsViewSchema.parse(await loadWps(forScreen(deps.reads))))),
  );
  app.post("/api/wifi/wps", (c) => post(c, wpsRequestSchema, (r) => saveWps(deps, r)));
}
