// The port cannot see the Deco's fresh read, so it cannot run checkIpv4State (a changed MTU or
// connection type does not show in an IPV4_SET body). Instead the gate marks the ticket with the
// exact params that passed the state check, and the port refuses an IPV4_SET without that mark.
// For src/server/gate/ only.

import type { GateTicket } from "../deco/ticket.ts";

const checked = new WeakMap<GateTicket, string>();

export const markStateChecked = (ticket: GateTicket, params: unknown): void => {
  checked.set(ticket, JSON.stringify(params));
};

export const isStateChecked = (ticket: GateTicket, params: unknown): boolean =>
  checked.has(ticket) && checked.get(ticket) === JSON.stringify(params);
