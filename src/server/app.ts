import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { compress } from "hono/compress";
import { auditListSchema, jobViewSchema, revertRequestSchema } from "../shared/schemas/jobs.ts";
import type { Health } from "../shared/schemas/health.ts";
import type { Db } from "./db/client.ts";
import type { RouterPort } from "./deco/port.ts";
import { mountAuth } from "./auth/panelAuth.ts";
import {
  createReads,
  inRequest,
  outsideRequest,
  unsettledWrites,
  type Reads,
  type ReadsPort,
} from "./features/reads.ts";
import type { HostSource } from "./features/clients/guard.ts";
import { mountIpv6Routes } from "./features/ipv6/routes.ts";
import { mountWanRoutes } from "./features/wan/routes.ts";
import { mountLanRoutes } from "./features/lan/routes.ts";
import { mountNodeRoutes } from "./features/nodes/routes.ts";
import { mountOptimizationRoutes } from "./features/optimization/routes.ts";
import { mountScheduleRoutes } from "./features/schedules/routes.ts";
import { mountDiagnosticsRoutes } from "./features/diagnostics/routes.ts";
import type { Diagnostics } from "./features/diagnostics/diagnostics.ts";
import type { SpeedTest } from "./features/diagnostics/speedtest.ts";
import { mountSpeedTestRoutes } from "./features/diagnostics/speedtestRoutes.ts";
import { mountWifiRoutes } from "./features/wifi/routes.ts";
import { mountQosRoutes } from "./features/qos/routes.ts";
import { mountReportRoutes } from "./features/report/routes.ts";
import { mountClientRoutes } from "./features/clients/routes.ts";
import { mountReadRoutes, requestIp } from "./features/routes.ts";
import { arpNeighbourMac, type NeighbourMac } from "./features/clients/neighbour.ts";
import type { Gate } from "./gate/jobs.ts";
import type { HostNet } from "./gate/lanBody.ts";
import { mountControl, type GateControl, type SessionControl } from "./controlRoutes.ts";
import type { Env } from "./env.ts";
import { limits } from "./limits.ts";
import { log } from "./log.ts";
import { getEntry } from "./deco/registry.ts";
import { snapshotsRepo } from "./repos/snapshotsRepo.ts";
import { auditRepo } from "./repos/auditRepo.ts";
import { writeJobsRepo, type WriteJobRow } from "./repos/writeJobsRepo.ts";
import { lanKeepOpensAt, parseCheck } from "./gate/rollback.ts";
import { GateRefusedError } from "./gate/policy.ts";

export type AppOptions = {
  // Opened and migrated by index.ts; routes get it as repos land.
  db?: Db;
  // The Deco, live or fake by DECO_MODE (createRouter); routes use it as features land.
  port?: RouterPort;
  // Directory with the built web app. Set in production; the dev server serves
  // the client itself, so the dev plugin leaves it out.
  clientDir?: string;
  // The Deco session and the write gate, for /api/status and the control
  // routes. Narrow views: routes never reach the router any other way.
  session?: SessionControl;
  // The full gate (createWiring) also carries submit(); feature write routes need it.
  gate?: GateControl &
    Partial<
      Pick<
        Gate,
        | "submit"
        | "check"
        | "preflight"
        | "busy"
        | "settled"
        | "keepChanges"
        | "revertChanges"
        | "revertTurnsIpv6On"
        | "revertTurnsQosOn"
      >
    >;
  // The shared read cache (createWiring). Without it the app makes its own,
  // which only suits a single long-lived app (tests).
  reads?: Reads;
  // Network Diagnostics (createWiring). Its routes are mounted only when given.
  diagnostics?: Diagnostics;
  // Speed Test (Cloudflare): mounted only when given (SPEEDTEST_PROVIDER not off).
  speedtest?: SpeedTest;
  // The panel host's own MACs and IPs for the block guard (the OS's by
  // default), and the request-address reader. Tests only.
  hostIdentity?: HostSource;
  // The panel host's IPv4 networks for the LAN IP and DHCP checks (the OS's by default). Tests only.
  hostNets?: () => HostNet[];
  requestIp?: (c: Context) => string | undefined;
  neighbourMac?: NeighbourMac;
  // Clock, for tests of session expiry and lockouts.
  now?: () => number;
};

export function createApp(env: Env, options: AppOptions = {}) {
  const app = new Hono();

  // API replies only when large; the web app's files are compressed where they are served.
  // compress() judges size by Content-Length, which c.json() does not set, so it is set here.
  app.use("/api/*", compress({ threshold: limits.apiCompressMinBytes }), async (c, next) => {
    await next();
    const body = await c.res.arrayBuffer();
    c.res = new Response(body, c.res);
    c.res.headers.set("Content-Length", String(body.byteLength));
  });

  // The API is live data: never let a browser or proxy reuse an answer.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  // Which request a screen's reads are for, so the newest go first and abandoned ones are
  // dropped (features/reads.ts).
  app.use("/api/*", (c, next) => inRequest(c.req.raw.signal, next));

  // Never put error details in the response; they go to the redacted log.
  app.onError((err, c) => {
    log.error("unhandled error", c.req.method, c.req.path, err);
    return c.json({ error: "internal error" }, 500);
  });

  app.get("/api/health", (c) => {
    const body: Health = { ok: true, decoMode: env.DECO_MODE, writes: env.DECO_WRITES };
    return c.json(body);
  });

  const { db } = options;
  const now = options.now ?? Date.now;
  // Every /api route except health and the auth routes needs a panel session.
  // Without a db there is nothing to check a session against, so only health
  // is served then.
  if (db) mountAuth(app, { env, db, now });
  if (db && options.session && options.gate) {
    mountControl(app, { env, db, session: options.session, gate: options.gate, now });
  }
  if (db && options.port && options.session) {
    const reads =
      options.reads ??
      createReads({
        port: options.port as ReadsPort,
        session: options.session,
        now,
        unsettled: unsettledWrites(db),
      });
    // The ARP lookup only pairs with the real socket address; injected ones are fakes.
    const neighbourMac = options.neighbourMac ?? (options.requestIp ? undefined : arpNeighbourMac);
    mountReadRoutes(app, reads, db, options.hostIdentity, options.requestIp, neighbourMac);
    if (options.diagnostics)
      mountDiagnosticsRoutes(app, { diagnostics: options.diagnostics, db, now });
    mountScheduleRoutes(app, {
      db,
      reads,
      enabledAreas: env.DECO_WRITES,
      mode: env.DECO_MODE,
      requestIp: options.requestIp ?? requestIp,
      neighbourMac,
      host: options.hostIdentity,
      now,
    });
    if (options.speedtest) mountSpeedTestRoutes(app, options.speedtest);
    const gateSubmit = options.gate?.submit?.bind(options.gate);
    // A job belongs to no request (features/reads.ts).
    const submit: typeof gateSubmit =
      gateSubmit && ((spec) => outsideRequest(() => gateSubmit(spec)));
    mountClientRoutes(app, {
      reads,
      db,
      gate: submit
        ? {
            submit,
            preflight: options.gate?.preflight?.bind(options.gate),
            settled: options.gate?.settled?.bind(options.gate),
          }
        : undefined,
      requestIp: options.requestIp ?? requestIp,
      neighbourMac,
      host: options.hostIdentity,
      now,
    });
    const check = options.gate?.check?.bind(options.gate);
    if (submit && check && db) {
      // The last IPV6_GET saved with IPv6 on (the gate's snapshots), never a new read.
      const lastOn = () =>
        snapshotsRepo.latestWhere(
          db,
          getEntry("IPV6_GET")!.opcode,
          (j) => (j as { enable_ipv6?: unknown } | null)?.enable_ipv6 === true,
        )?.json;
      mountIpv6Routes(app, {
        reads,
        gate: { submit, check },
        lastOn,
        panelPort: env.PORT,
      });
      mountWifiRoutes(app, { reads, gate: { submit } });
      mountWanRoutes(app, { reads, gate: { submit } });
      const writeGate = { submit, preflight: options.gate?.preflight?.bind(options.gate) };
      mountQosRoutes(app, { reads, gate: writeGate });
      mountReportRoutes(app, { reads, gate: writeGate });
      mountNodeRoutes(app, {
        reads,
        gate: { submit, preflight: options.gate?.preflight?.bind(options.gate) },
      });
      const preflight = options.gate?.preflight?.bind(options.gate);
      const busy = options.gate?.busy?.bind(options.gate);
      if (preflight && busy) {
        mountOptimizationRoutes(app, {
          db,
          reads,
          port: options.port,
          gate: { submit, preflight, busy },
          now,
        });
      }
      mountLanRoutes(app, {
        reads,
        gate: { submit, preflight: options.gate?.preflight?.bind(options.gate) },
        panelPort: env.PORT,
        host: options.hostIdentity,
        hostNets: options.hostNets,
      });
    }
  }
  if (db) {
    // Polled by the UI for the live write status. No request or restore body.
    const jobView = (job: WriteJobRow) =>
      jobViewSchema.parse({
        id: job.id,
        area: job.area,
        name: job.name,
        state: job.state,
        disruptive: job.disruptive,
        paths: JSON.parse(job.pathsJson),
        busyUntil: job.busyUntil,
        error: job.error,
        rollback: job.rollbackState
          ? {
              state: job.rollbackState,
              // Null while the Deco is still locked after the write: the countdown has not started.
              deadline: job.rollbackDeadline,
              reason: job.rollbackReason,
              restoreJobId: job.rollbackJobId,
              keepNotBefore:
                job.rollbackState === "pending" && Number.isFinite(lanKeepOpensAt(job) ?? NaN)
                  ? lanKeepOpensAt(job)
                  : null,
              check: parseCheck(job.rollbackCheckJson),
              ...(job.rollbackState === "pending" &&
                options.gate?.revertTurnsQosOn?.(job) && { noAutoRevert: true }),
              revertConfirm:
                job.rollbackState === "pending" && options.gate?.revertTurnsIpv6On?.(job)
                  ? (getEntry("IPV6_SET")?.confirmWord ?? null)
                  : null,
            }
          : null,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      });
    const jobById = (raw: string | undefined) => {
      const id = Number(raw);
      return Number.isSafeInteger(id) && id > 0 ? writeJobsRepo.get(db, id) : undefined;
    };
    app.get("/api/jobs/:id", (c) => {
      const job = jobById(c.req.param("id"));
      return job ? c.json(jobView(job)) : c.json({ error: "not found" }, 404);
    });
    // Keep Changes / Revert on a job whose rollback is pending (logged-in only,
    // like every /api route). 409 when it is no longer pending.
    for (const action of ["keep", "revert"] as const) {
      app.post(`/api/jobs/:id/${action}`, async (c) => {
        const job = jobById(c.req.param("id"));
        if (!job) return c.json({ error: "not found" }, 404);
        const gate = options.gate;
        if (!gate?.keepChanges || !gate.revertChanges) return c.json({ error: "not found" }, 404);
        let done;
        if (action === "keep") {
          try {
            done = await outsideRequest(() => gate.keepChanges!(job.id));
          } catch (err) {
            // The latest connectivity check has not passed, or a LAN change is not settled: never kept.
            if (
              err instanceof GateRefusedError &&
              (err.reason === "check_not_passed" ||
                err.reason === "lan_not_settled" ||
                err.reason === "lan_changed")
            ) {
              return c.json({ error: err.message, reason: err.reason }, 409);
            }
            throw err;
          }
        } else {
          const body = revertRequestSchema.safeParse(await c.req.json().catch(() => ({})));
          if (!body.success) return c.json({ error: "invalid request" }, 400);
          try {
            done = await outsideRequest(() =>
              gate.revertChanges!(job.id, { confirm: body.data.confirm, pressed: true }),
            );
          } catch (err) {
            // Reverting would turn IPv6 back on and the word was not typed.
            if (err instanceof GateRefusedError && err.reason === "unconfirmed") {
              return c.json({ error: err.message, reason: err.reason }, 400);
            }
            throw err;
          }
        }
        if (!done) return c.json({ error: "this change is no longer waiting for an answer" }, 409);
        return c.json(jobView(writeJobsRepo.get(db, job.id)!));
      });
    }

    // Newest first. ?limit= (capped) and ?before=<audit id> to page.
    app.get("/api/audit", (c) => {
      const num = (v: string | undefined) =>
        v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined;
      const limit = Math.min(num(c.req.query("limit")) || limits.auditListMax, limits.auditListMax);
      const rows = auditRepo.list(db, { limit, before: num(c.req.query("before")) });
      return c.json(auditListSchema.parse({ rows }));
    });
  }

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

  if (options.clientDir) {
    // Files under /assets/ are named by their content. index.html names them, so it is
    // checked every time, also when it answers for a missing asset.
    app.use("*", async (c, next) => {
      await next();
      if (!c.res.ok) return;
      if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
        c.header("Cache-Control", "no-cache");
      } else if (c.req.path.startsWith("/assets/")) {
        c.header("Cache-Control", "public, max-age=31536000, immutable");
      }
    });
    app.use("*", compress());
    // build:server leaves a .gz beside each script and stylesheet; anything without one is
    // gzipped on the way out.
    app.use("*", serveStatic({ root: options.clientDir, precompressed: true }));
    // SPA fallback: any other GET gets the app shell, the router takes over.
    app.get("*", serveStatic({ root: options.clientDir, path: "index.html" }));
  }

  return app;
}

export type App = ReturnType<typeof createApp>;
