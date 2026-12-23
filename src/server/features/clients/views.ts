// Views built from the client context: the client detail extras, the blocked
// list and the reservation list.

import { macKey } from "../../../shared/mac.ts";
import type {
  BlockedView,
  ClientAccessView,
  ClientDetailView,
  ClientView,
  ReservationView,
} from "../../../shared/schemas/clients.ts";
import type { Db } from "../../db/client.ts";
import { deviceMetaRepo } from "../../repos/deviceMetaRepo.ts";
import { decodeText } from "../decode.ts";
import { findBlocked, findReservation, type ClientsContext } from "./context.ts";
import { mapClientType } from "./clients.ts";
import { addReservationGuard, blockGuard, reservationGuard } from "./guard.ts";
import { clientSettings, priorityState, type LinkChoices } from "./settings.ts";

// Block and Address Reservation: the part of the detail that needs the guard only.
export function accessExtras(
  db: Db,
  ctx: ClientsContext,
  client: ClientView,
): Omit<ClientAccessView, "readAt" | "stale"> {
  const blocked = findBlocked(ctx, client.mac) !== undefined;
  const reservation = findReservation(ctx, client.mac);
  const refusal = blocked
    ? { reason: "already_blocked" as const, message: "That device is already blocked." }
    : blockGuard(
        {
          mac: client.mac,
          ip: client.online ? client.ip : null,
          protected: deviceMetaRepo.get(db, client.mac)?.protected === true,
        },
        ctx.guard,
      );
  // As the add action checks it: a device that is this one or the panel host can
  // only keep its current address, so "can reserve" is asked at that address.
  const currentIp = client.online ? client.ip : null;
  return {
    blocked,
    reservation: reservation ? { ip: reservation.ip } : null,
    canBlock: refusal === null,
    blockRefusal: refusal,
    canAddReservation:
      addReservationGuard({ mac: client.mac, ip: currentIp ?? "" }, currentIp, ctx.guard) === null,
    canEditReservation: reservation ? reservationGuard(reservation, ctx.guard) === null : false,
  };
}

export function detailExtras(
  db: Db,
  ctx: ClientsContext,
  client: ClientView,
  links: LinkChoices,
  isolationOn: boolean | null,
): Omit<ClientDetailView, "client" | "readAt" | "stale"> {
  const raw = ctx.clients.find((c) => macKey(c.mac) === macKey(client.mac));
  const meta = deviceMetaRepo.get(db, client.mac) ?? null;
  return {
    ...accessExtras(db, ctx, client),
    priority: {
      enabled: raw?.enable_priority === true,
      remainTime: raw?.remain_time ?? null,
      countMax: ctx.priorityCountMax,
      qosReady: ctx.qosReady,
      ...priorityState(ctx, raw),
    },
    meta,
    settings: clientSettings(ctx, client.mac, links, {
      on: isolationOn,
      protected: meta?.protected === true,
    }),
  };
}

export function blockedView(
  db: Db,
  ctx: Pick<ClientsContext, "meta" | "blocked" | "blockedMax">,
): BlockedView {
  const metas = deviceMetaRepo.getMany(
    db,
    ctx.blocked.map((b) => b.mac),
  );
  return {
    ...ctx.meta,
    maxCount: ctx.blockedMax,
    clients: ctx.blocked.map((b) => ({
      mac: b.mac,
      name: decodeText(b.name) || b.mac,
      type: mapClientType(b.client_type),
      meta: metas.get(b.mac) ?? null,
    })),
  };
}

export function reservationView(ctx: ClientsContext): ReservationView {
  return {
    ...ctx.meta,
    maxCount: ctx.reservationsMax,
    lan: ctx.lan ?? { ip: "", mask: "" },
    reservations: ctx.reservations.map((r) => {
      const c = ctx.clients.find((x) => macKey(x.mac) === macKey(r.mac));
      return {
        mac: r.mac,
        ip: r.ip,
        name: c ? decodeText(c.name) || null : null,
        online: c?.online === true,
        editable: reservationGuard(r, ctx.guard) === null,
      };
    }),
  };
}
