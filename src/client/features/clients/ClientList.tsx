import type { ClientView } from "@shared/schemas/clients";
import { ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ItemGroup } from "@/components/ui/item";
import { ClientRow } from "./ClientRow";

export type SortKey = "name" | "down" | "up";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "down", label: "Download" },
  { key: "up", label: "Upload" },
];

// Case-insensitive match on name, IP, MAC and node.
export function filterClients(clients: readonly ClientView[], q: string): ClientView[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [...clients];
  return clients.filter((c) =>
    [c.name, c.ip, c.mac, c.nodeName].some((v) => v?.toLowerCase().includes(needle)),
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
  selectedMac,
  offlineAction,
}: {
  clients: readonly ClientView[];
  selectedMac?: string;
  // Sits under the offline list (Clear All).
  offlineAction?: React.ReactNode;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [offlineOpen, setOfflineOpen] = useState(false);

  const { online, offline } = useMemo(() => {
    const shown = sortClients(filterClients(clients, q), sort);
    return { online: shown.filter((c) => c.online), offline: shown.filter((c) => !c.online) };
  }, [clients, q, sort]);
  // A search should find offline clients too.
  const showOffline = offlineOpen || q.trim() !== "";
  const selected = (c: ClientView) => c.mac.toLowerCase() === selectedMac?.toLowerCase();

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <InputGroup className="h-11 min-w-0 flex-1 bg-surface">
          <InputGroupInput
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search clients"
            aria-label="Search clients"
          />
          <InputGroupAddon className="pl-3 text-ink-muted">
            <Search aria-hidden />
          </InputGroupAddon>
        </InputGroup>
        <NativeSelect
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          aria-label="Sort clients"
          className="shrink-0 [&_select]:h-11 [&_select]:bg-surface [&_select]:text-ink"
        >
          {SORTS.map((s) => (
            <NativeSelectOption key={s.key} value={s.key}>
              {s.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>

      <section aria-label="Online clients">
        <h2 className="px-1 pb-2 text-[15px] font-semibold">Online Clients ({online.length})</h2>
        <ItemGroup className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface">
          {online.length ? (
            online.map((c) => <ClientRow key={c.mac} client={c} selected={selected(c)} />)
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
        <CollapsibleTrigger className="flex min-h-12 w-full items-center justify-between rounded-2xl bg-surface px-4 text-[15px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Offline Clients ({offline.length})
          <ChevronDown
            className={`size-5 text-ink-muted ${showOffline ? "rotate-180" : ""}`}
            aria-hidden
          />
        </CollapsibleTrigger>
        {offline.length ? (
          <CollapsibleContent>
            <ItemGroup className="mt-2 gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface">
              {offline.map((c) => (
                <ClientRow key={c.mac} client={c} selected={selected(c)} />
              ))}
            </ItemGroup>
            {offlineAction}
          </CollapsibleContent>
        ) : null}
      </Collapsible>
    </div>
  );
}
