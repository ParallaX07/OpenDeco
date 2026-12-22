// What a schedule may do: the closed list, each calling the feature action the
// panel's own screens use, with all its guards. No router body is built here.

import { macKey } from "../../../shared/mac.ts";
import type { ScheduleAction } from "../../../shared/schemas/schedules.ts";
import { wirelessReadSchema, WIFI_BANDS } from "../../../shared/schemas/wifi.ts";
import type { Db } from "../../db/client.ts";
import type { Gate } from "../../gate/jobs.ts";
import { deviceMetaRepo, macHash } from "../../repos/deviceMetaRepo.ts";
import type { ScheduleRow } from "../../repos/schedulesRepo.ts";
import { blockClient, unblockClient, type ActionDeps } from "../clients/actions.ts";
import { loadContext, type ClientsContext } from "../clients/context.ts";
import { blockGuard, localHostIdentity, type HostSource } from "../clients/guard.ts";
import type { Started } from "../ipv6/ipv6.ts";
import { ReadsUnavailableError, type Reads } from "../reads.ts";
import { saveGuest } from "../wifi/wifi.ts";

export type RunDeps = {
  db: Db;
  reads: Reads;
  gate: Pick<Gate, "submit" | "preflight">;
  host?: HostSource;
};

// What to do now, from a fresh read. Nothing is sent by this.
export type Plan =
  | { kind: "already" }
  | { kind: "skip"; why: string }
  | { kind: "refuse"; why: string }
  | { kind: "send"; send: () => Promise<Started> };

// Actions that may be sent unattended in live mode; changed only by written
// amendment. The four are approved in writing (22 Dec 2026), but each joins only after an
// attended first run and an audit (docs/safety.md), so it is empty. The fake Deco runs all.
export const LIVE_SCHEDULE_ACTIONS: ReadonlySet<ScheduleAction> = new Set([]);

// A missing mode counts as live.
export const liveHeld = (mode: "fake" | "live" | undefined, action: ScheduleAction): boolean =>
  mode !== "fake" && !LIVE_SCHEDULE_ACTIONS.has(action);

// The panel acts from its own host: that is who the guards see asking.
const PANEL_IP = "127.0.0.1";

async function fresh(reads: Reads, name: string) {
  reads.invalidate(name);
  const r = await reads.get(name);
  if (r.stale) throw new ReadsUnavailableError("disconnected", null, "only an old read");
  return r.value;
}

const byHash = <T extends { mac: string }>(list: readonly T[], hash: string) =>
  list.find((c) => macHash(c.mac) === hash);

// The block guard at run time. There is no requester, so the device that made
// the schedule (kept as a hash) is refused by itself, and also handed to the
// guard as the requester while it is online. The panel host is read from the OS.
export function scheduledBlockRefusal(
  db: Db,
  row: Pick<ScheduleRow, "creatorHash">,
  mac: string,
  ctx: ClientsContext,
): string | null {
  if (row.creatorHash && macHash(mac) === row.creatorHash) {
    return "This is the device that made the schedule, so it is never blocked.";
  }
  const entry = ctx.clients.find((c) => macKey(c.mac) === macKey(mac));
  return (
    blockGuard(
      {
        mac,
        ip: entry?.online && entry.ip ? entry.ip : null,
        protected: deviceMetaRepo.isProtected(db, mac),
      },
      ctx.guard,
    )?.message ?? null
  );
}

async function guestPlan(deps: RunDeps, enabled: boolean): Promise<Plan> {
  const read = wirelessReadSchema.parse(await fresh(deps.reads, "WIRELESS_GET"));
  const bands = WIFI_BANDS.map((b) => read[b]?.guest?.enable);
  if (bands.some((v) => typeof v !== "boolean")) {
    return { kind: "refuse", why: "The Deco did not report the Guest Network." };
  }
  if (bands.every((v) => v === enabled)) return { kind: "already" };
  return { kind: "send", send: () => saveGuest(deps, { enabled }) };
}

async function clientPlan(deps: RunDeps, row: ScheduleRow): Promise<Plan> {
  const hash = row.targetHash;
  if (!hash) return { kind: "refuse", why: "The schedule has no device." };
  const host = (deps.host ?? localHostIdentity)();
  for (const name of ["CLIENT_LIST_GET", "BLOCKED_LIST_GET"]) await fresh(deps.reads, name);
  const load = (requesterMac?: string) =>
    loadContext(deps.reads, { requesterIp: PANEL_IP, requesterMac, host });
  let ctx = await load();
  const blocked = byHash(ctx.blocked, hash);
  const actions: ActionDeps = { reads: deps.reads, db: deps.db, gate: deps.gate, host: () => host };
  if (row.action === "unblock") {
    if (!blocked) return { kind: "already" };
    return {
      kind: "send",
      send: () => unblockClient(actions, { requesterIp: PANEL_IP }, { mac: blocked.mac }),
    };
  }
  if (blocked) return { kind: "already" };
  const target = byHash(ctx.clients, hash);
  if (!target) return { kind: "skip", why: "The device is not in the Deco's list." };
  const creator = row.creatorHash ? byHash(ctx.clients, row.creatorHash) : undefined;
  const requesterMac = creator ? macKey(creator.mac) : undefined;
  if (requesterMac) ctx = await load(requesterMac);
  const why = scheduledBlockRefusal(deps.db, row, target.mac, ctx);
  if (why) return { kind: "refuse", why };
  return {
    kind: "send",
    send: () => blockClient(actions, { requesterIp: PANEL_IP, requesterMac }, { mac: target.mac }),
  };
}

export const SCHEDULE_RUNNERS: Record<
  ScheduleAction,
  (deps: RunDeps, row: ScheduleRow) => Promise<Plan>
> = {
  guest_on: (deps) => guestPlan(deps, true),
  guest_off: (deps) => guestPlan(deps, false),
  block: clientPlan,
  unblock: clientPlan,
};
