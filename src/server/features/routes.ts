// GET /api/overview (and its cards), /api/clients, /api/clients/:mac (and /access). Read-only; every router
// read goes through the read layer, never straight to the port.

import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, Hono } from "hono";
import {
  clientAccessViewSchema,
  clientDetailViewSchema,
  clientsViewSchema,
  type ClientView,
} from "../../shared/schemas/clients.ts";
import {
  overviewInternetViewSchema,
  overviewNodesViewSchema,
  overviewViewSchema,
} from "../../shared/schemas/overview.ts";
import type { Db } from "../db/client.ts";
import { loadContext } from "./clients/context.ts";
import { localHostIdentity, type HostSource } from "./clients/guard.ts";
import type { NeighbourMac } from "./clients/neighbour.ts";
import { macKey } from "../../shared/mac.ts";
import { loadLinkChoices, readIsolationSwitch } from "./clients/settings.ts";
import { accessExtras, detailExtras } from "./clients/views.ts";
import { loadClients } from "./clients/clients.ts";
import { loadOverview, loadOverviewInternet, loadOverviewNodes } from "./overview/overview.ts";
import {
  forScreen,
  readMeta,
  ReadsUnavailableError,
  unavailableBody,
  type Reads,
} from "./reads.ts";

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
  app.get("/api/overview/internet", (c) =>
    respond(c, async () => overviewInternetViewSchema.parse(await loadOverviewInternet(screen))),
  );
  app.get("/api/overview/nodes", (c) =>
    respond(c, async () => overviewNodesViewSchema.parse(await loadOverviewNodes(screen))),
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
      const { clients, ...meta } = await loadClients(screen);
      return clientsViewSchema.parse({ ...meta, clients: withMe(c, clients) });
    }),
  );

  // One client with its guard context; 404 when the Deco does not list it.
  async function forClient(
    c: Context,
    skip: Parameters<typeof loadContext>[2],
    build: (
      client: ClientView,
      ctx: Awaited<ReturnType<typeof loadContext>>,
      meta: ReturnType<typeof readMeta>,
    ) => Promise<object>,
  ) {
    const mac = (c.req.param("mac") ?? "").toLowerCase();
    try {
      const { clients, ...listMeta } = await loadClients(screen);
      const client = withMe(c, clients).find((x) => x.mac.toLowerCase() === mac);
      if (!client) return c.json({ error: "not found" }, 404);
      const ip = ipOf(c);
      const ctx = await loadContext(
        screen,
        { requesterIp: ip, requesterMac: ip ? macOf(ip) : undefined, host: host() },
        skip,
      );
      return c.json(await build(client, ctx, readMeta([listMeta, ctx.meta])));
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }

  app.get("/api/clients/:mac", (c) =>
    forClient(c, ["CLIENT_LEASE_GET"], async (client, ctx, meta) =>
      clientDetailViewSchema.parse({
        ...meta,
        client,
        ...detailExtras(
          db,
          ctx,
          client,
          await loadLinkChoices(screen),
          await readIsolationSwitch(screen),
        ),
      }),
    ),
  );
  app.get("/api/clients/:mac/access", (c) =>
    forClient(c, ["CLIENT_LEASE_GET", "BANDWIDTH_GET"], async (client, ctx, meta) =>
      clientAccessViewSchema.parse({ ...meta, ...accessExtras(db, ctx, client) }),
    ),
  );
}
