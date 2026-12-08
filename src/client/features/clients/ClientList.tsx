import type { ClientView } from "@shared/schemas/clients";
import { ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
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
}: {
  clients: readonly ClientView[];
  selectedMac?: string;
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
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted"
            aria-hidden
          />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search clients"
            aria-label="Search clients"
            className="h-11 bg-surface pl-9"
          />
        </div>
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
        <div className="overflow-hidden rounded-2xl bg-surface">
          {online.length ? (
            online.map((c) => <ClientRow key={c.mac} client={c} selected={selected(c)} />)
          ) : (
            <p className="px-4 py-6 text-sm text-ink-muted">No online clients match.</p>
          )}
        </div>
      </section>

      <section aria-label="Offline clients">
        <button
          type="button"
          onClick={() => setOfflineOpen((o) => !o)}
          aria-expanded={showOffline}
          className="flex min-h-12 w-full items-center justify-between rounded-2xl bg-surface px-4 text-[15px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Offline Clients ({offline.length})
          <ChevronDown
            className={`size-5 text-ink-muted ${showOffline ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
        {showOffline && offline.length ? (
          <div className="mt-2 overflow-hidden rounded-2xl bg-surface">
            {offline.map((c) => (
              <ClientRow key={c.mac} client={c} selected={selected(c)} />
            ))}
          </div>
        ) : null}
      </section>
    </div>
  );
}
