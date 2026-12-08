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
import { loadClients } from "./clients/clients.ts";
import { loadOverview } from "./overview/overview.ts";
import { ReadsUnavailableError, unavailableBody, type Reads } from "./reads.ts";

// The LAN address the request came from. Never from a header (spoofable).
function requestIp(c: Context): string | undefined {
  try {
    const addr = getConnInfo(c).remote.address;
    return addr?.replace(/^::ffff:/, "");
  } catch {
    return undefined; // not a real socket (tests)
  }
}

export function mountReadRoutes(app: Hono, reads: Reads): void {
  async function respond(c: Context, build: () => Promise<unknown>) {
    try {
      return c.json(await build());
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }

  app.get("/api/overview", (c) =>
    respond(c, async () => overviewViewSchema.parse(await loadOverview(reads))),
  );

  const withMe = (c: Context, clients: ClientView[]) => {
    const ip = requestIp(c);
    return clients.map((x) => ({ ...x, isMe: ip !== undefined && x.online && x.ip === ip }));
  };

  app.get("/api/clients", (c) =>
    respond(c, async () => {
      const { clients, readAt, stale } = await loadClients(reads);
      return clientsViewSchema.parse({ readAt, stale, clients: withMe(c, clients) });
    }),
  );

  app.get("/api/clients/:mac", async (c) => {
    const mac = c.req.param("mac").toLowerCase();
    try {
      const { clients, readAt, stale } = await loadClients(reads);
      const client = withMe(c, clients).find((x) => x.mac.toLowerCase() === mac);
      if (!client) return c.json({ error: "not found" }, 404);
      return c.json(clientDetailViewSchema.parse({ readAt, stale, client }));
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  });
}
