// /api/ipv4 (read + one write route) and the Advanced views (/api/mac-clone, /api/wan-port,
// /api/iptv) with one write route each. Writes go through the gate.

import type { Context, Hono } from "hono";
import { ipv4SaveRequestSchema, ipv4ViewSchema } from "../../../shared/schemas/ipv4.ts";
import { iptvSaveRequestSchema, iptvViewSchema } from "../../../shared/schemas/iptv.ts";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import { macCloneSaveRequestSchema, macCloneViewSchema } from "../../../shared/schemas/macClone.ts";
import { wanPortSaveRequestSchema, wanPortViewSchema } from "../../../shared/schemas/wanPort.ts";
import type { Gate } from "../../gate/jobs.ts";
import { forScreen, ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import {
  loadIptv,
  loadMacClone,
  loadWanPort,
  saveIptv,
  saveMacClone,
  saveWanPort,
} from "./advanced.ts";
import { loadIpv4, saveIpv4 } from "./ipv4.ts";

export function mountWanRoutes(app: Hono, deps: { reads: Reads; gate: Pick<Gate, "submit"> }) {
  async function respond(c: Context, run: () => Promise<Response>) {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }

  app.get("/api/ipv4", (c) =>
    respond(c, async () => c.json(ipv4ViewSchema.parse(await loadIpv4(forScreen(deps.reads))))),
  );
  app.get("/api/mac-clone", (c) =>
    respond(c, async () =>
      c.json(macCloneViewSchema.parse(await loadMacClone(forScreen(deps.reads)))),
    ),
  );
  app.get("/api/wan-port", (c) =>
    respond(c, async () =>
      c.json(wanPortViewSchema.parse(await loadWanPort(forScreen(deps.reads)))),
    ),
  );
  app.get("/api/iptv", (c) =>
    respond(c, async () => c.json(iptvViewSchema.parse(await loadIptv(forScreen(deps.reads))))),
  );
  const post = <T>(
    path: string,
    schema: {
      safeParse: (
        v: unknown,
      ) =>
        | { success: true; data: T }
        | { success: false; error: { issues: { message: string }[] } };
    },
    run: (req: T) => ReturnType<typeof saveIpv4>,
  ) =>
    app.post(path, async (c) => {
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
    });
  post("/api/ipv4/save", ipv4SaveRequestSchema, (req) => saveIpv4(deps, req));
  post("/api/mac-clone/save", macCloneSaveRequestSchema, (req) => saveMacClone(deps, req));
  post("/api/wan-port/save", wanPortSaveRequestSchema, (req) => saveWanPort(deps, req));
  post("/api/iptv/save", iptvSaveRequestSchema, (req) => saveIptv(deps, req));
}
