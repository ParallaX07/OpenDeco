import { BULK_CLIENT_MAX } from "@shared/cadence";
import { canonicalV6 } from "@shared/ipv6Addr";
import { macKey } from "@shared/mac";
import type { ClientIpv6View, ClientView } from "@shared/schemas/clients";
import { ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup } from "@/components/ui/item";
import { groupClass } from "@/features/ipv6/rows";
import { cn } from "cn";
import { ClientRow } from "./ClientRow";

export type SortKey = "name" | "down" | "up";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "down", label: "Download" },
  { key: "up", label: "Upload" },
];

// Each client's IPv6 addresses by macKey.
export const ipv6ByMac = (view: ClientIpv6View | undefined) =>
  new Map(view?.clients.map((c) => [macKey(c.mac), c.ips]));

// Case-insensitive match on name, IP, IPv6, MAC, node and vendor.
export function filterClients(
  clients: readonly ClientView[],
  q: string,
  ipv6: ReadonlyMap<string, readonly string[]> = new Map(),
): ClientView[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...clients];
  // A full address typed in another spelling.
  const address = canonicalV6(needle) ?? needle;
  return clients.filter(
    (c) =>
      [c.name, c.ip, c.mac, c.nodeName, c.vendor].some((v) => v?.toLowerCase().includes(needle)) ||
      ipv6.get(macKey(c.mac))?.some((ip) => ip.includes(address)),
  );
}

export function sortClients(clients: readonly ClientView[], key: SortKey): ClientView[] {
  const byName = (a: ClientView, b: ClientView) => a.name.localeCompare(b.name);
  return clients.toSorted((a, b) => {
    if (key === "down") return (b.downKBps ?? 0) - (a.downKBps ?? 0) || byName(a, b);
    if (key === "up") return (b.upKBps ?? 0) - (a.upKBps ?? 0) || byName(a, b);
    return byName(a, b);
  });
}

export function ClientList({
  clients,
  ipv6,
  selectedMac,
  offlineAction,
  picking,
  entrance,
}: {
  clients: readonly ClientView[];
  // Undefined until its own read answers.
  ipv6?: ClientIpv6View;
  selectedMac?: string;
  // Sits under the offline list (Clear All).
  offlineAction?: React.ReactNode;
  // Set while picking clients for a bulk action.
  picking?: { picked: ReadonlySet<string>; toggle: (mac: string) => void };
  // The first-arrival class for the online rows (useEntrance).
  entrance?: string;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [offlineOpen, setOfflineOpen] = useState(false);

  const addresses = useMemo(() => ipv6ByMac(ipv6), [ipv6]);
  const { online, offline } = useMemo(() => {
    const shown = sortClients(filterClients(clients, q, addresses), sort);
    return { online: shown.filter((c) => c.online), offline: shown.filter((c) => !c.online) };
  }, [clients, addresses, q, sort]);
  // A search should find offline clients too.
  const showOffline = offlineOpen || q.trim() !== "";
  const selected = (c: ClientView) => c.mac.toLowerCase() === selectedMac?.toLowerCase();
  const row = (c: ClientView) => {
    const checked = picking?.picked.has(c.mac) === true;
    return (
      <ClientRow
        key={c.mac}
        client={c}
        v6={{ prefix: ipv6?.prefix ?? null, ips: addresses.get(macKey(c.mac)) ?? [] }}
        selected={selected(c)}
        pick={
          picking && {
            checked,
            disabled: !checked && picking.picked.size >= BULK_CLIENT_MAX,
            toggle: () => picking.toggle(c.mac),
          }
        }
      />
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <InputGroup className="min-w-0 flex-1">
          <InputGroupInput
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search clients"
            aria-label="Search clients"
          />
          <InputGroupAddon className="text-ink-muted">
            <Search aria-hidden />
          </InputGroupAddon>
        </InputGroup>
        <NativeSelect
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label="Sort clients"
          className="shrink-0"
        >
          {SORTS.map((s) => (
            <NativeSelectOption key={s.key} value={s.key}>
              {s.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      <section aria-label="Online clients">
        <h2 className="border-b border-line pt-3 pb-2 text-sm font-medium text-ink-muted">
          Online Clients ({online.length})
        </h2>
        <ItemGroup className={cn(groupClass, entrance)}>
          {online.length ? (
            online.map(row)
          ) : (
            <Empty className="p-6">
              <EmptyDescription>No online clients match.</EmptyDescription>
            </Empty>
          )}
        </ItemGroup>
      </section>

      <Collapsible
        render={<section aria-label="Offline clients" />}
        open={showOffline}
        onOpenChange={setOfflineOpen}
      >
        <CollapsibleTrigger className="flex min-h-11 w-full items-center justify-between border-b border-line text-sm font-medium text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Offline Clients ({offline.length})
          <ChevronDown
            className={cn(
              "size-5 transition-transform duration-(--dur-move) ease-in-out",
              showOffline && "rotate-180",
            )}
            aria-hidden
          />
        </CollapsibleTrigger>
        {offline.length ? (
          <CollapsibleContent className="-mx-4 h-(--collapsible-panel-height) overflow-hidden px-4 transition-[height] duration-(--dur-move) ease-in-out data-ending-style:h-0 data-starting-style:h-0">
            <ItemGroup className={groupClass}>{offline.map(row)}</ItemGroup>
            {offlineAction}
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </div>
  );
}
