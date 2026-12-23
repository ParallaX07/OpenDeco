// /api/nodes (Location, reboot), /api/led and /api/reboot-schedule. Writes go through the gate
// and answer 202 with the job id.

import type { Context, Hono } from "hono";
import type { z } from "zod";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import {
  ledSaveRequestSchema,
  ledViewSchema,
  locationRequestSchema,
  nodesViewSchema,
  rebootRequestSchema,
  rebootScheduleViewSchema,
  scheduleSaveRequestSchema,
} from "../../../shared/schemas/nodes.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { forScreen, ReadsUnavailableError, unavailableBody } from "../reads.ts";
import {
  loadLed,
  loadNodes,
  loadSchedule,
  rebootNodes,
  saveLed,
  saveLocation,
  saveSchedule,
  type Deps,
} from "./nodes.ts";

export function mountNodeRoutes(app: Hono, deps: Deps): void {
  const { reads } = deps;
  async function respond(c: Context, run: () => Promise<Response>) {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }
  const get = <S extends z.ZodType>(path: string, schema: S, load: () => Promise<unknown>) =>
    app.get(path, (c) => respond(c, async () => c.json(schema.parse(await load()) as object)));
  const post = <S extends z.ZodType>(
    path: string,
    schema: S,
    run: (req: z.infer<S>) => Promise<Started>,
  ) =>
    app.post(path, async (c) => {
      const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success) {
        return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
      }
      return respond(c, async () => {
        const r = await run(parsed.data);
        if (r.ok) {
          return c.json(
            jobStartedSchema.parse({ jobId: r.jobId, jobIds: r.jobIds, warning: r.warning }),
            202,
          );
        }
        return c.json(
          { error: r.error, reason: r.reason },
          r.reason === "not_found" ? 404 : r.kind === "invalid" ? 400 : 409,
        );
      });
    });

  get("/api/nodes", nodesViewSchema, () => loadNodes(forScreen(reads)));
  post("/api/nodes/location", locationRequestSchema, (req) => saveLocation(deps, req));
  post("/api/nodes/reboot", rebootRequestSchema, (req) => rebootNodes(deps, req));
  get("/api/led", ledViewSchema, () => loadLed(forScreen(reads)));
  post("/api/led/save", ledSaveRequestSchema, (req) => saveLed(deps, req.mode));
  get("/api/reboot-schedule", rebootScheduleViewSchema, () => loadSchedule(forScreen(reads)));
  post("/api/reboot-schedule/save", scheduleSaveRequestSchema, (req) => saveSchedule(deps, req));
}
