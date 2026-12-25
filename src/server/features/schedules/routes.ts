// /api/schedules (logged in, like every /api route). Saving sends nothing: it
// only records what the runner (scheduler.ts) will send later.

import type { Context, Hono } from "hono";
import {
  needsClient,
  SCHEDULE_AREAS,
  scheduleEnabledSchema,
  scheduleSaveSchema,
  schedulesViewSchema,
  type ScheduleRunView,
  type ScheduleSave,
} from "../../../shared/schemas/schedules.ts";
import { wirelessReadSchema } from "../../../shared/schemas/wifi.ts";
import type { Db } from "../../db/client.ts";
import { limits } from "../../limits.ts";
import { deviceMetaRepo, macHash } from "../../repos/deviceMetaRepo.ts";
import { schedulesRepo, type ScheduleRow, type ScheduleRunRow } from "../../repos/schedulesRepo.ts";
import { loadClients } from "../clients/clients.ts";
import { findBlocked, findClient, loadContext } from "../clients/context.ts";
import { blockGuard, localHostIdentity, type HostSource } from "../clients/guard.ts";
import type { NeighbourMac } from "../clients/neighbour.ts";
import { decodeText } from "../decode.ts";
import { ReadsUnavailableError, unavailableBody, type Reads } from "../reads.ts";
import { guestUnsafe, liveHeld } from "./actions.ts";
import { hostZone, nextRun, readDays } from "./nextRun.ts";

export type ScheduleRouteDeps = {
  db: Db;
  reads: Reads;
  enabledAreas: readonly string[];
  // DECO_MODE. Left out: live (LIVE_SCHEDULE_ACTIONS).
  mode?: "fake" | "live";
  requestIp: (c: Context) => string | undefined;
  neighbourMac?: NeighbourMac;
  host?: HostSource;
  now?: () => number;
};

type Target = { targetHash: string | null; targetName: string | null; creatorHash: string | null };
type Refusal = { error: string; reason: string };
const NONE: Target = { targetHash: null, targetName: null, creatorHash: null };

export function mountScheduleRoutes(app: Hono, deps: ScheduleRouteDeps): void {
  const { db, reads } = deps;
  const now = deps.now ?? Date.now;
  const areaOn = (action: ScheduleRow["action"]) =>
    deps.enabledAreas.includes(SCHEDULE_AREAS[action]);
  const areaOff = (action: ScheduleRow["action"]): Refusal => ({
    error: `Changes to "${SCHEDULE_AREAS[action]}" are off. Run the setup again to allow them.`,
    reason: "area_off",
  });

  const unreadable = "Its saved settings can't be read. Delete it and add it again.";
  const moved = { error: "The schedule changed meanwhile. Look again.", reason: "changed" };

  const heldError = {
    error: "Schedules don't run on your Deco yet, so this can't be saved or switched on.",
    reason: "live_held",
  };

  function view() {
    const all = schedulesRepo.list(db);
    const rows = all.filter((r) => readDays(r));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const runView = (run: ScheduleRunRow): ScheduleRunView => {
      const row = byId.get(run.scheduleId)!;
      return { ...run, action: row.action, targetName: row.targetName };
    };
    const runs = schedulesRepo
      .recentRuns(db, limits.scheduleRunsShown)
      .filter((r) => byId.has(r.scheduleId));
    return schedulesViewSchema.parse({
      zone: hostZone(),
      areas: {
        wifi: deps.enabledAreas.includes("wifi"),
        clients: deps.enabledAreas.includes("clients"),
      },
      max: limits.scheduleMax,
      graceMinutes: limits.scheduleGraceMs / 60_000,
      schedules: rows.map((row) => {
        const last = schedulesRepo.lastRun(db, row.id);
        return {
          ...row,
          days: readDays(row)!,
          time: row.minutes,
          areaOn: areaOn(row.action),
          creatorKnown: row.creatorHash !== null,
          lastRun: last ? runView(last) : null,
        };
      }),
      runs: runs.map(runView),
      broken: all.filter((r) => !byId.has(r.id)).map((r) => ({ id: r.id, reason: unreadable })),
    });
  }

  // The chosen client, checked for this request: a block is refused for the
  // asking device, the panel host and everything else the Clients screen refuses.
  // `keep`: the stored target of the schedule being edited.
  async function target(
    c: Context,
    action: ScheduleRow["action"],
    mac: string | undefined,
    keep: ScheduleRow | undefined,
  ): Promise<Target | Refusal> {
    if (action === "guest_on") {
      // Judged here when the Deco can be read; every run judges it again.
      try {
        const why = guestUnsafe(wirelessReadSchema.parse((await reads.get("WIRELESS_GET")).value));
        if (why) return { error: why, reason: "guest_unsafe" };
      } catch (err) {
        if (!(err instanceof ReadsUnavailableError)) throw err;
      }
    }
    if (!needsClient(action)) return NONE;
    const ip = deps.requestIp(c);
    const requesterMac = ip ? deps.neighbourMac?.(ip) : undefined;
    const ctx = await loadContext(reads, {
      requesterIp: ip,
      requesterMac,
      host: (deps.host ?? localHostIdentity)(),
    });
    const wanted =
      mac ?? [...ctx.clients, ...ctx.blocked].find((x) => macHash(x.mac) === keep?.targetHash)?.mac;
    const listed = wanted ? findClient(ctx, wanted) : undefined;
    const blocked = wanted ? findBlocked(ctx, wanted) : undefined;
    const found = listed ?? blocked;
    if (!found) {
      return { error: "Pick a device the Deco lists.", reason: "not_found" };
    }
    const targetHash = macHash(found.mac);
    // Named as the Clients screen shows it, or as the Block List does.
    const shown = listed
      ? (await loadClients(reads)).clients.find((x) => x.mac === listed.mac)?.name
      : deviceMetaRepo.get(db, found.mac)?.alias || decodeText(blocked?.name ?? "");
    const same = keep?.targetHash === targetHash;
    const out: Target = {
      targetHash,
      targetName: shown || (same ? keep.targetName : null) || "Unknown device",
      // The first creator stays protected; a change of action or a new block sets it.
      creatorHash: null,
    };
    if (action !== "block") return out;
    out.creatorHash =
      keep?.action === "block" && keep.creatorHash
        ? keep.creatorHash
        : requesterMac
          ? macHash(requesterMac)
          : ctx.guard.requesterMac
            ? macHash(ctx.guard.requesterMac)
            : null;
    if (out.creatorHash === targetHash) {
      return {
        error: "This is the device that made the schedule: it is never blocked.",
        reason: "self",
      };
    }
    const why = blockGuard(
      {
        mac: found.mac,
        ip: listed?.online && listed.ip ? listed.ip : null,
        protected: deviceMetaRepo.isProtected(db, found.mac),
      },
      ctx.guard,
    );
    return why ? { error: why.message, reason: why.reason } : out;
  }

  const body = async (c: Context) => c.req.json().catch(() => undefined);
  const rowOf = (c: Context) => schedulesRepo.get(db, Number(c.req.param("id")));
  async function respond(c: Context, run: () => Promise<Response>) {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ReadsUnavailableError) return c.json(unavailableBody(err), 503);
      throw err;
    }
  }

  async function save(c: Context, keep: ScheduleRow | undefined) {
    const parsed = scheduleSaveSchema.safeParse(await body(c));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "invalid request" }, 400);
    }
    const req: ScheduleSave = parsed.data;
    if (liveHeld(deps.mode, req.action)) return c.json(heldError, 409);
    if (!areaOn(req.action)) return c.json(areaOff(req.action), 409);
    return respond(c, async () => {
      const who = await target(c, req.action, req.mac, keep);
      if ("error" in who) return c.json(who, 409);
      // Read again after the awaits, with none before the write.
      const current = keep && schedulesRepo.get(db, keep.id);
      if (keep && !current) return c.json({ error: "not found" }, 404);
      if (current && current.revision !== keep.revision) return c.json(moved, 409);
      if (!keep && schedulesRepo.list(db).length >= limits.scheduleMax) {
        return c.json(
          { error: `There can be ${limits.scheduleMax} schedules.`, reason: "full" },
          409,
        );
      }
      const t = now();
      const days = req.days.toSorted((a, b) => a - b);
      const zone = hostZone();
      // An edit never switches a schedule back on, nor clears why it was paused.
      const enabled = current?.enabled ?? true;
      const fields = {
        action: req.action,
        ...who,
        daysJson: JSON.stringify(days),
        minutes: req.time,
        zone,
        enabled,
        nextRunAt: enabled ? nextRun(days, req.time, zone, t) : null,
        failures: enabled ? 0 : current!.failures,
        pausedReason: current?.pausedReason ?? null,
        updatedAt: t,
      };
      if (!current) schedulesRepo.insert(db, { ...fields, createdAt: t });
      else if (!schedulesRepo.revise(db, current.id, keep!.revision, fields)) {
        return c.json(moved, 409);
      }
      return c.json(view(), keep ? 200 : 201);
    });
  }

  app.get("/api/schedules", (c) => c.json(view()));
  app.post("/api/schedules", (c) => save(c, undefined));
  app.put("/api/schedules/:id", (c) => {
    const row = rowOf(c);
    if (!row) return c.json({ error: "not found" }, 404);
    return readDays(row) ? save(c, row) : c.json({ error: unreadable, reason: "unreadable" }, 409);
  });

  // Off always works. On is a save: the area and the device are checked again.
  app.post("/api/schedules/:id/enabled", async (c) => {
    const row = rowOf(c);
    if (!row) return c.json({ error: "not found" }, 404);
    const parsed = scheduleEnabledSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "invalid request" }, 400);
    const { enabled } = parsed.data;
    // Off is unconditional: no revision compared, nothing read.
    if (!enabled) {
      schedulesRepo.switchOff(db, row.id, now());
      return c.json(view());
    }
    if (liveHeld(deps.mode, row.action)) return c.json(heldError, 409);
    const days = readDays(row);
    if (!days) return c.json({ error: unreadable, reason: "unreadable" }, 409);
    if (!areaOn(row.action)) return c.json(areaOff(row.action), 409);
    return respond(c, async () => {
      const who = await target(c, row.action, undefined, row);
      if ("error" in who) return c.json(who, 409);
      const t = now();
      const saved = schedulesRepo.revise(db, row.id, row.revision, {
        enabled: true,
        nextRunAt: nextRun(days, row.minutes, row.zone, t),
        failures: 0,
        pausedReason: null,
        updatedAt: t,
      });
      return saved ? c.json(view()) : c.json(moved, 409);
    });
  });

  app.post("/api/schedules/:id/delete", (c) => {
    const row = rowOf(c);
    if (!row) return c.json({ error: "not found" }, 404);
    schedulesRepo.remove(db, row.id);
    return c.json(view());
  });
}
