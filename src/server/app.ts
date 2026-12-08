import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { auditListSchema, jobViewSchema } from "../shared/schemas/jobs.ts";
import type { Health } from "../shared/schemas/health.ts";
import type { Db } from "./db/client.ts";
import type { RouterPort } from "./deco/port.ts";
import type { Env } from "./env.ts";
import { limits } from "./limits.ts";
import { log } from "./log.ts";
import { auditRepo } from "./repos/auditRepo.ts";
import { writeJobsRepo } from "./repos/writeJobsRepo.ts";

export type AppOptions = {
  // Opened and migrated by index.ts; routes get it as repos land.
  db?: Db;
  // The Deco, live or fake by DECO_MODE (createRouter); routes use it as features land.
  port?: RouterPort;
  // Directory with the built web app. Set in production; the dev server serves
  // the client itself, so the dev plugin leaves it out.
  clientDir?: string;
};

export function createApp(env: Env, options: AppOptions = {}) {
  const app = new Hono();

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
  if (db) {
    // Polled by the UI for the live write status. No request or restore body.
    app.get("/api/jobs/:id", (c) => {
      const id = Number(c.req.param("id"));
      const job = Number.isSafeInteger(id) && id > 0 ? writeJobsRepo.get(db, id) : undefined;
      if (!job) return c.json({ error: "not found" }, 404);
      return c.json(
        jobViewSchema.parse({
          id: job.id,
          area: job.area,
          name: job.name,
          state: job.state,
          disruptive: job.disruptive,
          paths: JSON.parse(job.pathsJson),
          busyUntil: job.busyUntil,
          error: job.error,
          createdAt: job.createdAt,
          updatedAt: job.updatedAt,
        }),
      );
    });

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
    app.use("*", serveStatic({ root: options.clientDir }));
    // SPA fallback: any other GET gets the app shell, the router takes over.
    app.get("*", serveStatic({ root: options.clientDir, path: "index.html" }));
  }

  return app;
}

export type App = ReturnType<typeof createApp>;
