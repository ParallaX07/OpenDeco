// GET /api/overview, /api/clients, /api/clients/:mac. Read-only; every router
// read goes through the read layer, never straight to the port.

import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, Hono } from "hono";
import {
  clientDetailViewSchema,
  clientsViewSchema,
  type ClientView,
} from "../../shared/schemas/clients.ts";
import { overviewViewSchema } from "../../shared/schemas/overview.ts";
import type { Db } from "../db/client.ts";
import { loadContext } from "./clients/context.ts";
import { localHostIdentity, type HostSource } from "./clients/guard.ts";
import type { NeighbourMac } from "./clients/neighbour.ts";
import { macKey } from "../../shared/mac.ts";
import { loadLinkChoices, readIsolationSwitch } from "./clients/settings.ts";
import { detailExtras } from "./clients/views.ts";
import { loadClients } from "./clients/clients.ts";
import { loadOverview } from "./overview/overview.ts";
import { forScreen, ReadsUnavailableError, unavailableBody, type Reads } from "./reads.ts";

// The LAN address the request came from. Never from a header (spoofable).
export function requestIp(c: Context): string | undefined {
  try {
    const addr = getConnInfo(c).remote.address;
    return addr?.replace(/^::ffff:/, "");
  } catch {
    return undefined; // not a real socket (tests)
  }
}

export function mountReadRoutes(
  app: Hono,
  reads: Reads,
  db: Db,
  host: HostSource = localHostIdentity,
  ipOf: (c: Context) => string | undefined = requestIp,
  macOf: NeighbourMac = () => undefined,
): void {
  // Everything mounted here is a screen's GET.
  const screen = forScreen(reads);
  async function respond(c: Context, build: () => Promise<unknown>) {
    try {
      return c.json(await build());
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }

  app.get("/api/overview", (c) =>
    respond(c, async () => overviewViewSchema.parse(await loadOverview(screen))),
  );

  const withMe = (c: Context, clients: ClientView[]) => {
    const ip = ipOf(c);
    const mac = ip ? macOf(ip) : undefined;
    return clients.map((x) => ({
      ...x,
      isMe: x.online && ((ip !== undefined && x.ip === ip) || (!!mac && macKey(x.mac) === mac)),
    }));
  };

  app.get("/api/clients", (c) =>
    respond(c, async () => {
      const { clients, readAt, stale } = await loadClients(screen);
      return clientsViewSchema.parse({ readAt, stale, clients: withMe(c, clients) });
    }),
  );

  app.get("/api/clients/:mac", async (c) => {
    const mac = c.req.param("mac").toLowerCase();
    try {
      const { clients, readAt, stale } = await loadClients(screen);
      const client = withMe(c, clients).find((x) => x.mac.toLowerCase() === mac);
      if (!client) return c.json({ error: "not found" }, 404);
      const ip = ipOf(c);
      const ctx = await loadContext(
        screen,
        { requesterIp: ip, requesterMac: ip ? macOf(ip) : undefined, host: host() },
        ["CLIENT_LEASE_GET"],
      );
      return c.json(
        clientDetailViewSchema.parse({
          readAt: Math.min(readAt, ctx.meta.readAt),
          stale: stale || ctx.meta.stale,
          client,
          ...detailExtras(
            db,
            ctx,
            client,
            await loadLinkChoices(screen),
            await readIsolationSwitch(screen),
          ),
        }),
      );
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  });
}
