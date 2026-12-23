// /api/port-forwarding, /api/upnp, /api/sip-alg, /api/ddns and /api/static-routes: reads, and one
// write route per action. Writes go through the gate and answer 202 with the job id.

import type { Context, Hono } from "hono";
import type { z } from "zod";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import { dhcpSaveRequestSchema, dhcpViewSchema } from "../../../shared/schemas/dhcp.ts";
import { lanIpSaveRequestSchema, lanIpViewSchema } from "../../../shared/schemas/lanIp.ts";
import {
  ddnsOffRequestSchema,
  ddnsViewSchema,
  switchSaveRequestSchema,
  switchViewSchema,
} from "../../../shared/schemas/nat.ts";
import {
  pfAddRequestSchema,
  pfEditRequestSchema,
  pfRemoveRequestSchema,
  portForwardingViewSchema,
} from "../../../shared/schemas/portForwarding.ts";
import {
  routeAddRequestSchema,
  routeEditRequestSchema,
  routeRemoveRequestSchema,
  staticRoutesViewSchema,
} from "../../../shared/schemas/staticRoutes.ts";
import type { Gate } from "../../gate/jobs.ts";
import { localHostNets } from "../../hostNets.ts";
import type { HostNet } from "../../gate/lanBody.ts";
import type { HostSource } from "../clients/guard.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { forScreen, ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import {
  addPortForward,
  editPortForward,
  loadPortForwarding,
  removePortForward,
} from "./portForwarding.ts";
import {
  addStaticRoute,
  editStaticRoute,
  loadStaticRoutes,
  removeStaticRoute,
} from "./staticRoutes.ts";
import { loadDhcp, saveDhcp } from "./dhcp.ts";
import { loadLanIp, saveLanIp } from "./lanIp.ts";
import { loadDdns, loadSwitch, saveSwitch, turnDdnsOff } from "./switches.ts";

export type LanRouteDeps = {
  reads: Reads;
  gate: Pick<Gate, "submit"> & Partial<Pick<Gate, "preflight">>;
  // The port the panel listens on (a rule may never forward it) and the host's own addresses.
  panelPort: number;
  host?: HostSource;
  // The panel host's IPv4 networks (the LAN IP and DHCP checks); the OS's by default.
  hostNets?: () => HostNet[];
};

export function mountLanRoutes(app: Hono, deps: LanRouteDeps): void {
  const { reads, gate, panelPort, host } = deps;
  const hostNets = deps.hostNets ?? localHostNets;
  const pf = { reads, gate, panelPort, host };
  const plain = { reads, gate };
  const rt = { reads, gate, host };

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
      : c.json(
          { error: r.error, reason: r.reason },
          r.reason === "not_found" ? 404 : r.kind === "invalid" ? 400 : 409,
        );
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
      return respond(c, async () => started(c, await run(parsed.data)));
    });

  app.get("/api/port-forwarding", (c) =>
    respond(c, async () =>
      c.json(portForwardingViewSchema.parse(await loadPortForwarding(forScreen(reads)))),
    ),
  );
  post("/api/port-forwarding", pfAddRequestSchema, (req) => addPortForward(pf, req));
  post("/api/port-forwarding/edit", pfEditRequestSchema, (req) => editPortForward(pf, req));
  post("/api/port-forwarding/remove", pfRemoveRequestSchema, (req) => removePortForward(pf, req));

  for (const kind of ["upnp", "sip-alg"] as const) {
    app.get(`/api/${kind}`, (c) =>
      respond(c, async () =>
        c.json(switchViewSchema.parse(await loadSwitch(forScreen(reads), kind))),
      ),
    );
    post(`/api/${kind}/save`, switchSaveRequestSchema, (req) =>
      saveSwitch(plain, kind, req.enable),
    );
  }

  app.get("/api/ddns", (c) =>
    respond(c, async () => c.json(ddnsViewSchema.parse(await loadDdns(forScreen(reads))))),
  );
  post("/api/ddns/off", ddnsOffRequestSchema, () => turnDdnsOff(plain));

  app.get("/api/static-routes", (c) =>
    respond(c, async () =>
      c.json(staticRoutesViewSchema.parse(await loadStaticRoutes(forScreen(reads)))),
    ),
  );
  post("/api/static-routes", routeAddRequestSchema, (req) => addStaticRoute(rt, req));
  post("/api/static-routes/edit", routeEditRequestSchema, (req) => editStaticRoute(rt, req));
  post("/api/static-routes/remove", routeRemoveRequestSchema, (req) =>
    removeStaticRoute(plain, req),
  );

  // LAN IP and DHCP Server: guarded, watched writes (DHCP_SET m4-verified, jobs 77-80; LAN_IP_SET inferred, job 81 write-back only).
  app.get("/api/dhcp", (c) =>
    respond(c, async () =>
      c.json(dhcpViewSchema.parse(await loadDhcp(forScreen(reads), hostNets))),
    ),
  );
  post("/api/dhcp/save", dhcpSaveRequestSchema, (req) => saveDhcp({ ...plain, hostNets }, req));
  app.get("/api/lan-ip", (c) =>
    respond(c, async () =>
      c.json(lanIpViewSchema.parse(await loadLanIp(forScreen(reads), hostNets))),
    ),
  );
  post("/api/lan-ip/save", lanIpSaveRequestSchema, (req) => saveLanIp({ ...plain, hostNets }, req));
}
