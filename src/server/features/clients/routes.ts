// Client write routes, the blocked and reservation lists, and local meta.
// Writes answer 202 with the job id; the UI follows /api/jobs/:id. Router
// reads go through the read layer; writes through the gate (actions.ts).

import type { Context, Hono } from "hono";
import type { z } from "zod";
import { jobStartedSchema } from "../../../shared/schemas/ipv6.ts";
import { bulkRequestSchema, bulkViewSchema } from "../../../shared/schemas/bulk.ts";
import {
  blockedViewSchema,
  clearAllRequestSchema,
  clearAllViewSchema,
  clientIpv6ViewSchema,
  clientIsolationViewSchema,
  clientRenameRequestSchema,
  clientSwitchRequestSchema,
  linkPriorityRequestSchema,
  priorityRequestSchema,
  clientTypeRequestSchema,
  deviceMetaSchema,
  reservationAddRequestSchema,
  reservationEditRequestSchema,
  reservationRemoveRequestSchema,
  reservationViewSchema,
} from "../../../shared/schemas/clients.ts";
import { macKey } from "../../../shared/mac.ts";
import type { Db } from "../../db/client.ts";
import type { Gate } from "../../gate/jobs.ts";
import { deviceMetaRepo } from "../../repos/deviceMetaRepo.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { forScreen, ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import { limits } from "../../limits.ts";
import {
  addReservation,
  blockClient,
  editReservation,
  preflight,
  removeReservation,
  renameClient,
  setClientType,
  unblockClient,
  type ActionDeps,
  type Who,
} from "./actions.ts";
import { loadClientIpv6 } from "./clientIpv6.ts";
import { loadBlocked, loadContext } from "./context.ts";
import { currentBatch, dismissBatch, startBatch, stopBatch } from "./bulk.ts";
import {
  clearOfflineClients,
  clearAllView,
  loadIsolation,
  removeClient,
  setClientIsolation,
  setClientMesh,
  setGlobalIsolation,
  setLinkPriority,
  setPriority,
} from "./settings.ts";
import { localHostIdentity, type HostSource } from "./guard.ts";
import type { NeighbourMac } from "./neighbour.ts";
import { blockedView, reservationView } from "./views.ts";

export type ClientRouteDeps = {
  reads: Reads;
  db: Db;
  // Absent: only the reads and local meta are served.
  gate?: Pick<Gate, "submit"> & Partial<Pick<Gate, "preflight" | "settled">>;
  // The request's socket address (never a header).
  requestIp: (c: Context) => string | undefined;
  // The MAC behind a request address (the host's ARP table); none in tests.
  neighbourMac?: NeighbourMac;
  host?: HostSource;
  now?: () => number;
};

// A MAC as it appears in a URL: separators and hex, nothing else.
const MAC_PARAM = /^[A-Za-z0-9:.-]{1,32}$/;

export function mountClientRoutes(app: Hono, deps: ClientRouteDeps): void {
  const { reads, db } = deps;
  const now = deps.now ?? Date.now;
  // For the GET views only: the writes below take `reads`.
  const screen = forScreen(reads);
  const host = deps.host ?? localHostIdentity;
  const who = (c: Context): Who => {
    const requesterIp = deps.requestIp(c);
    const requesterMac = requesterIp ? deps.neighbourMac?.(requesterIp) : undefined;
    return { requesterIp, requesterMac };
  };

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
  async function post<S extends z.ZodType>(
    c: Context,
    schema: S | undefined,
    run: (req: z.infer<S>) => Promise<Started>,
  ) {
    let req: unknown = {};
    if (schema) {
      const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
      if (!parsed.success) {
        return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
      }
      req = parsed.data;
    }
    return respond(c, async () => started(c, await run(req as z.infer<S>)));
  }

  app.get("/api/blocked", (c) =>
    respond(c, async () =>
      c.json(blockedViewSchema.parse(blockedView(db, await loadBlocked(screen)))),
    ),
  );
  app.get("/api/reservations", (c) =>
    respond(c, async () => {
      const ctx = await loadContext(screen, { ...who(c), host: host() }, [
        "BLOCKED_LIST_GET",
        "BANDWIDTH_GET",
        "CLIENT_LEASE_GET",
      ]);
      return c.json(reservationViewSchema.parse(reservationView(ctx)));
    }),
  );

  // Its own route: IPv6 must never delay or fail the client list.
  app.get("/api/client-ipv6", (c) =>
    respond(c, async () => c.json(clientIpv6ViewSchema.parse(await loadClientIpv6(screen)))),
  );

  app.get("/api/client-isolation", (c) =>
    respond(c, async () => c.json(clientIsolationViewSchema.parse(await loadIsolation(screen)))),
  );
  app.get("/api/client-isolation/clear-all", (c) =>
    respond(c, async () => {
      const ctx = await loadContext(screen, { ...who(c), host: host() }, [
        "BANDWIDTH_GET",
        "CLIENT_LEASE_GET",
      ]);
      return c.json(clearAllViewSchema.parse(clearAllView(ctx)));
    }),
  );

  // Local alias, notes and tags: SQLite only, no router read.
  const macOf = (c: Context) => {
    const mac = c.req.param("mac");
    return MAC_PARAM.test(mac ?? "") && macKey(mac!) !== "" ? mac! : undefined;
  };
  app.get("/api/clients/:mac/meta", (c) => {
    const mac = macOf(c);
    if (!mac) return c.json({ error: "invalid MAC address" }, 400);
    return c.json(
      deviceMetaSchema.parse(
        deviceMetaRepo.get(db, mac) ?? { alias: null, notes: null, tags: [], protected: false },
      ),
    );
  });
  app.put("/api/clients/:mac/meta", async (c) => {
    const mac = macOf(c);
    if (!mac) return c.json({ error: "invalid MAC address" }, 400);
    const parsed = deviceMetaSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    const meta = {
      ...parsed.data,
      alias: parsed.data.alias?.trim() || null,
      notes: parsed.data.notes?.trim() || null,
    };
    deviceMetaRepo.set(db, mac, meta, now());
    return c.json(meta);
  });

  // The last or running bulk action: what was done, failed and not tried.
  const bulk = () => bulkViewSchema.parse({ batch: currentBatch(db) });
  app.get("/api/bulk-clients", (c) => c.json(bulk()));
  app.post("/api/bulk-clients/stop", (c) => {
    stopBatch(db);
    return c.json(bulk());
  });
  app.post("/api/bulk-clients/dismiss", (c) => {
    dismissBatch(db);
    return c.json(bulk());
  });

  const { gate } = deps;
  if (!gate) return;
  const actions: ActionDeps = { reads, db, gate, host };
  app.post("/api/bulk-clients", async (c) => {
    const parsed = bulkRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    if (parsed.data.items.length > limits.bulkClientMax) {
      return c.json({ error: `Select at most ${limits.bulkClientMax} clients at a time` }, 400);
    }
    const off = preflight(actions, parsed.data.action === "reserve" ? "reservations" : "clients");
    if (off) return started(c, off);
    return respond(c, async () => {
      const r = await startBatch(
        { ...actions, settled: gate.settled?.bind(gate) },
        who(c),
        parsed.data,
      );
      return r.ok
        ? c.json(bulkViewSchema.parse({ batch: r.batch }), 202)
        : c.json({ error: r.error, reason: "busy" }, 409);
    });
  });
  app.post("/api/clients/:mac/rename", (c) =>
    post(c, clientRenameRequestSchema, (req) =>
      renameClient(actions, who(c), { mac: c.req.param("mac"), name: req.name }),
    ),
  );
  app.post("/api/clients/:mac/type", (c) =>
    post(c, clientTypeRequestSchema, (req) =>
      setClientType(actions, who(c), { mac: c.req.param("mac"), type: req.type }),
    ),
  );
  const mac = (c: Context) => c.req.param("mac")!;
  app.post("/api/clients/:mac/mesh", (c) =>
    post(c, clientSwitchRequestSchema, (req) =>
      setClientMesh(actions, who(c), { mac: mac(c), ...req }),
    ),
  );
  app.post("/api/clients/:mac/isolation", (c) =>
    post(c, clientSwitchRequestSchema, (req) =>
      setClientIsolation(actions, who(c), { mac: mac(c), ...req }),
    ),
  );
  app.post("/api/clients/:mac/priority", (c) =>
    post(c, priorityRequestSchema, (req) => setPriority(actions, who(c), { mac: mac(c), ...req })),
  );
  app.post("/api/clients/:mac/link", (c) =>
    post(c, linkPriorityRequestSchema, (req) =>
      setLinkPriority(actions, who(c), { mac: mac(c), ...req }),
    ),
  );
  app.post("/api/clients/:mac/remove", (c) =>
    post(c, undefined, () => removeClient(actions, who(c), { mac: mac(c) })),
  );
  app.post("/api/offline-clients/clear", (c) =>
    post(c, clearAllRequestSchema, (req) => clearOfflineClients(actions, who(c), req)),
  );
  app.post("/api/client-isolation", (c) =>
    post(c, clientSwitchRequestSchema, (req) => setGlobalIsolation(actions, who(c), req)),
  );
  app.post("/api/clients/:mac/block", (c) =>
    post(c, undefined, () => blockClient(actions, who(c), { mac: c.req.param("mac") })),
  );
  app.post("/api/blocked/:mac/unblock", (c) =>
    post(c, undefined, () => unblockClient(actions, who(c), { mac: c.req.param("mac") })),
  );
  app.post("/api/reservations", (c) =>
    post(c, reservationAddRequestSchema, (req) => addReservation(actions, who(c), req)),
  );
  app.post("/api/reservations/edit", (c) =>
    post(c, reservationEditRequestSchema, (req) => editReservation(actions, who(c), req)),
  );
  app.post("/api/reservations/remove", (c) =>
    post(c, reservationRemoveRequestSchema, (req) => removeReservation(actions, who(c), req)),
  );
}
