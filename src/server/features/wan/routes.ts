// /api/ipv4 (read + one write route) and the read-only Advanced views
// (/api/mac-clone, /api/wan-port, /api/iptv). Writes go through the gate (ipv4.ts).

import type { Context, Hono } from "hono";
import { ipv4SaveRequestSchema, ipv4ViewSchema } from "../../../shared/schemas/ipv4.ts";
import { iptvViewSchema } from "../../../shared/schemas/iptv.ts";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import { macCloneViewSchema } from "../../../shared/schemas/macClone.ts";
import { wanPortViewSchema } from "../../../shared/schemas/wanPort.ts";
import type { Gate } from "../../gate/jobs.ts";
import { ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import { loadIptv, loadMacClone, loadWanPort } from "./advanced.ts";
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
    respond(c, async () => c.json(ipv4ViewSchema.parse(await loadIpv4(deps.reads)))),
  );
  app.get("/api/mac-clone", (c) =>
    respond(c, async () => c.json(macCloneViewSchema.parse(await loadMacClone(deps.reads)))),
  );
  app.get("/api/wan-port", (c) =>
    respond(c, async () => c.json(wanPortViewSchema.parse(await loadWanPort(deps.reads)))),
  );
  app.get("/api/iptv", (c) =>
    respond(c, async () => c.json(iptvViewSchema.parse(await loadIptv(deps.reads)))),
  );
  app.post("/api/ipv4/save", async (c) => {
    const parsed = ipv4SaveRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    return respond(c, async () => {
      const r = await saveIpv4(deps, parsed.data);
      return r.ok
        ? c.json(
            jobStartedSchema.parse({ jobId: r.jobId, jobIds: r.jobIds, warning: r.warning }),
            202,
          )
        : c.json({ error: r.error, reason: r.reason }, r.kind === "invalid" ? 400 : 409);
    });
  });
}
