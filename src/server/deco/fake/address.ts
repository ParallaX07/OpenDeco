// Test helper: a fake Deco that answers only at the LAN address it currently holds.
// The real Deco re-addresses its LAN on LAN_IP_SET; the fake keeps listening on 127.0.0.1, so the
// session's discover / connect / probe are wrapped to answer only for the address the fake's own
// LAN_IP_GET reports. A session aimed at the old address then finds nothing, like on a real LAN.

import { discover, type TdpInfo } from "../tdp.ts";
import type { FakeDeco } from "./index.ts";

const OP_LAN_IP_GET = 0x4211;

export const fakeLanIp = (fake: FakeDeco): string | undefined =>
  (fake.readState(OP_LAN_IP_GET) as { lan_ip?: { ip?: string } } | undefined)?.lan_ip?.ip;

export function addressAware(fake: FakeDeco) {
  const here = (host: string) => host === fakeLanIp(fake);
  return {
    discover: async (host: string): Promise<TdpInfo | null> =>
      here(host) ? discover(fake.host, { port: fake.tdpPort, timeoutMs: 1000 }) : null,
    // The session connects to the address it found; the fake is really on its loopback host.
    mapHost: <T extends { host: string }>(opts: T): T => ({ ...opts, host: fake.host }),
    probe: async (host: string, port: number): Promise<boolean> => here(host) && port > 0,
  };
}
