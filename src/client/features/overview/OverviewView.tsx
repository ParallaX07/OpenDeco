import type { OverviewView as Overview } from "@shared/schemas/overview";
import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { ClientRow } from "@/features/clients/ClientRow";
import { Skeleton } from "@/components/ui/skeleton";
import { formatSpeed } from "@/lib/format";
import { Topology } from "./Topology";

const ONLINE_ROWS = 5;

export function statusText(o: Overview): { text: string; tone: "ok" | "warn" | "danger" } {
  if (o.internet.status === "offline") return { text: "The internet is down.", tone: "danger" };
  const down = o.nodes.find((n) => !n.online);
  if (down) return { text: `${down.name} is offline.`, tone: "warn" };
  if (o.internet.status === "unknown") return { text: "Internet status unknown.", tone: "warn" };
  return { text: "Everything looks good.", tone: "ok" };
}

const DOT = { ok: "bg-ok", warn: "bg-warn", danger: "bg-danger" } as const;

function WanCard({ wan }: { wan: Overview["wan"] }) {
  const [shown, setShown] = useState(false);
  const ip = wan.ip ?? "n/a";
  return (
    <div className="rounded-2xl bg-surface p-4">
      <div className="text-[13px] text-ink-muted">
        Internet · {wan.type?.toUpperCase() ?? "n/a"}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[17px] font-semibold tabular-nums" data-testid="wan-ip">
          {shown || !wan.ip ? ip : "•••.•••.•••.•••"}
        </span>
        {wan.ip ? (
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-label={shown ? "Hide WAN IP" : "Show WAN IP"}
            aria-pressed={shown}
            className="grid size-11 place-items-center rounded-full text-ink-muted outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {shown ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function OverviewView({
  overview: o,
  clients,
  clientsLoading = false,
}: {
  overview: Overview;
  clients: readonly ClientView[];
  clientsLoading?: boolean;
}) {
  const status = statusText(o);
  const online = clients
    .filter((c) => c.online)
    .toSorted(
      (a, b) => (b.downKBps ?? 0) + (b.upKBps ?? 0) - ((a.downKBps ?? 0) + (a.upKBps ?? 0)),
    );
  return (
    <div className="grid gap-3 lg:grid-cols-[2fr_1fr] lg:items-start lg:gap-4">
      <section className="rounded-2xl bg-surface p-4" aria-label="Network status">
        <div className="flex items-center gap-2">
          <span className={`size-2.5 rounded-full ${DOT[status.tone]}`} aria-hidden />
          <span className="text-[15px] font-medium" data-testid="status-text">
            {status.text}
          </span>
        </div>
        <div
          className="mt-3 flex rounded-xl bg-surface-2 py-2 tabular-nums"
          aria-label="Live speed"
        >
          <div className="flex-1 text-center">
            <div className="text-[12px] text-ink-muted">Download</div>
            <div className="text-lg font-semibold text-down">
              ↓ {o.speed ? formatSpeed(o.speed.downKBps) : "n/a"}
            </div>
          </div>
          <div className="flex-1 text-center">
            <div className="text-[12px] text-ink-muted">Upload</div>
            <div className="text-lg font-semibold text-up">
              ↑ {o.speed ? formatSpeed(o.speed.upKBps) : "n/a"}
            </div>
          </div>
        </div>
        <Topology nodes={o.nodes} />
      </section>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 lg:gap-4">
        <WanCard wan={o.wan} />
        <section className="overflow-hidden rounded-2xl bg-surface sm:col-span-2 lg:col-span-1">
          <Link
            to="/clients"
            search={{}}
            className="flex min-h-12 items-center justify-between px-4 text-[15px] font-semibold outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring"
          >
            Online Clients ({o.clients.online})
            <ChevronRight className="size-5 text-ink-muted" aria-hidden />
          </Link>
          {clientsLoading && online.length === 0
            ? Array.from({ length: Math.min(o.clients.online, ONLINE_ROWS) }, (_, i) => (
                <div key={i} className="flex h-14 items-center gap-3 border-b border-line px-4">
                  <Skeleton className="size-10 shrink-0 rounded-full" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ))
            : online.slice(0, ONLINE_ROWS).map((c) => <ClientRow key={c.mac} client={c} />)}
        </section>
      </div>
    </div>
  );
}
