// /api/ipv6 routes. Reads go through the read layer; writes through the gate
// (see ipv6.ts). A write answers with the job id; the UI follows /api/jobs/:id.

import type { Context, Hono } from "hono";
import type { z } from "zod";
import {
  firewallAddRequestSchema,
  firewallEditRequestSchema,
  firewallRemoveRequestSchema,
  firewallViewSchema,
  ipv6ClientsViewSchema,
  ipv6SaveRequestSchema,
  ipv6ViewSchema,
  jobStartedSchema,
} from "../../../shared/schemas/ipv6.ts";
import type { Gate } from "../../gate/jobs.ts";
import { forScreen, ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import {
  addRule,
  editRule,
  loadFirewall,
  loadIpv6,
  loadIpv6Clients,
  removeRule,
  saveSettings,
  type Started,
} from "./ipv6.ts";

export function mountIpv6Routes(
  app: Hono,
  deps: {
    reads: Reads;
    gate: Pick<Gate, "submit" | "check">;
    lastOn?: () => unknown;
    panelPort: number;
    // Tests: this computer's IPv6 addresses.
    hostV6?: () => string[];
  },
) {
  async function respond(c: Context, run: () => Promise<Response>) {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }
  const started = (c: Context, r: Started) =>
    r.ok
      ? c.json(
          jobStartedSchema.parse({ jobId: r.jobId, jobIds: r.jobIds, warning: r.warning }),
          202,
        )
      : c.json({ error: r.error, reason: r.reason }, r.kind === "invalid" ? 400 : 409);
  async function post<S extends z.ZodType>(
    c: Context,
    schema: S,
    run: (req: z.infer<S>) => Promise<Started>,
  ) {
    const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    return respond(c, async () => started(c, await run(parsed.data)));
  }

  app.get("/api/ipv6", (c) =>
    respond(c, async () =>
      c.json(ipv6ViewSchema.parse(await loadIpv6(forScreen(deps.reads), deps.lastOn))),
    ),
  );
  app.get("/api/ipv6/firewall", (c) =>
    respond(c, async () =>
      c.json(firewallViewSchema.parse(await loadFirewall(forScreen(deps.reads)))),
    ),
  );
  app.get("/api/ipv6/clients", (c) =>
    respond(c, async () =>
      c.json(ipv6ClientsViewSchema.parse(await loadIpv6Clients(forScreen(deps.reads)))),
    ),
  );
  app.post("/api/ipv6/settings", (c) =>
    post(c, ipv6SaveRequestSchema, (req) => saveSettings(deps, req)),
  );
  app.post("/api/ipv6/firewall/add", (c) =>
    post(c, firewallAddRequestSchema, (req) => addRule(deps, req)),
  );
  app.post("/api/ipv6/firewall/edit", (c) =>
    post(c, firewallEditRequestSchema, (req) => editRule(deps, req)),
  );
  app.post("/api/ipv6/firewall/remove", (c) =>
    post(c, firewallRemoveRequestSchema, (req) => removeRule(deps, req)),
  );
}
