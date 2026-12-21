// The panel host's own IPv4 networks (address, mask, interface), for the checks that need to know
// whether this computer can still reach the Deco after its LAN address changes. With
// `network_mode: host` these are the host's real interfaces.

import { networkInterfaces } from "node:os";
import type { HostNet } from "./gate/lanBody.ts";

export function localHostNets(): HostNet[] {
  const out: HostNet[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family === "IPv4" && !i.internal) out.push({ name, ip: i.address, mask: i.netmask });
    }
  }
  return out;
}
