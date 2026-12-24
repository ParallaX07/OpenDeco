// Each client's IPv6 addresses, for the clients screens.

import { canonicalV6, strip64 } from "../../../shared/ipv6Addr.ts";
import { macKey } from "../../../shared/mac.ts";
import type { ClientIpv6View } from "../../../shared/schemas/clients.ts";
import { ipv6ClientsReadSchema, ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";
import { registerReadSecrets } from "../ipv6/ipv6.ts";
import { readMeta, type Reads } from "../reads.ts";

export async function loadClientIpv6(reads: Reads): Promise<ClientIpv6View> {
  const v6 = await reads.get("IPV6_GET");
  registerReadSecrets(v6.value);
  const read = ipv6ReadSchema.parse(v6.value);
  // Never read the list with IPv6 off: that read makes the Deco ping its neighbours.
  if (!read.enable_ipv6) return { ...readMeta([v6]), prefix: null, clients: [] };
  const list = await reads.get("IPV6_CLIENT_LIST_GET");
  const clients = new Map<string, { mac: string; ips: string[] }>();
  for (const e of ipv6ClientsReadSchema.parse(list.value).client_list) {
    const ip = canonicalV6(strip64(e.ip ?? ""));
    const key = macKey(e.mac ?? "");
    if (ip === null || key === "") continue;
    const entry = clients.get(key) ?? { mac: e.mac!, ips: [] };
    if (!entry.ips.includes(ip)) entry.ips.push(ip);
    clients.set(key, entry);
  }
  return {
    ...readMeta([v6, list]),
    prefix: canonicalV6(strip64(String(read.lan?.prefix ?? ""))),
    clients: [...clients.values()],
  };
}
