// The write gate's ticket: proof that src/server/gate/ approved a write. Only the
// gate may call mintGateTicket (a test scans the source tree). Both port.ts and
// session.ts check it with isGateTicket, so a write can't reach the router
// without one even if a caller skips the port.

const GATE_TICKET: unique symbol = Symbol("GateTicket");

export type GateTicket = {
  readonly [GATE_TICKET]: true;
  readonly area: string;
  readonly jobId: number;
};

const issued = new WeakSet<object>();

// For src/server/gate/ only.
export function mintGateTicket(grant: { area: string; jobId: number }): GateTicket {
  const ticket = Object.freeze({ ...grant, [GATE_TICKET]: true as const });
  issued.add(ticket);
  return ticket;
}

export const isGateTicket = (value: unknown): value is GateTicket =>
  typeof value === "object" && value !== null && issued.has(value);
