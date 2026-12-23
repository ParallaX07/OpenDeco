import type { OverviewNodesView } from "@shared/schemas/overview";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Cable, Globe, Wifi } from "lucide-react";

// Our own simple drawing of a round mesh unit: a disc with a soft ring and a
// status dot. Not TP-Link artwork.
function Unit({ online }: { online: boolean }) {
  return (
    <svg viewBox="0 0 64 64" className="size-12 sm:size-16" aria-hidden>
      <circle cx="32" cy="32" r="30" className="fill-brand-tonal stroke-line" strokeWidth="1.5" />
      <circle cx="32" cy="32" r="21" className="fill-surface stroke-line" strokeWidth="1.5" />
      <circle cx="32" cy="32" r="4" className={online ? "fill-ok" : "fill-danger"} />
    </svg>
  );
}

// `clientCount` is absent until the client list is in.
export type TopologyNode = OverviewNodesView["nodes"][number] & { clientCount?: number };

function backhaulLabel(n: TopologyNode): string {
  const b = n.backhaul;
  if (!b || b.type === "unknown") return "";
  if (b.type === "wired") return "Ethernet";
  return b.band ? `${b.band} GHz` : "Wi-Fi";
}

// A node column: unit with the count badge inside its bounds, name (up to two
// lines), and the Main tag or a same-height spacer.
function NodeCard({ node }: { node: TopologyNode }) {
  return (
    <Link
      to="/nodes/$id"
      params={{ id: node.id }}
      aria-label={`${node.name}: details`}
      className="flex min-w-0 flex-col items-center gap-1 rounded-xl text-center outline-none focus-visible:ring-2 focus-visible:ring-brand"
    >
      <div className="relative">
        <Unit online={node.online} />
        {node.clientCount === undefined ? null : (
          <Badge
            className="absolute -top-1 -right-1 h-auto min-w-5 px-1 text-[11px] font-semibold tabular-nums"
            aria-label={`${node.clientCount} clients`}
          >
            {node.clientCount}
          </Badge>
        )}
      </div>
      <span className="line-clamp-2 w-full text-[11px] leading-tight font-medium break-words sm:text-[13px]">
        {node.name}
      </span>
      {node.role === "main" ? (
        <Badge variant="main" className="h-auto text-[11px]">
          Main
        </Badge>
      ) : null}
    </Link>
  );
}

function Internet() {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-surface-2 text-brand-ink sm:size-16">
        <Globe className="size-6 sm:size-8" aria-hidden />
      </span>
      <span className="text-[12px] font-medium sm:text-[13px]">Internet</span>
    </div>
  );
}

// A link segment: the line is centred on the units (their middle), the
// backhaul label sits centred under it.
function LinkLine({ label, icon }: { label?: string; icon?: "wired" | "wireless" }) {
  const Icon = icon === "wired" ? Cable : Wifi;
  return (
    <div className="relative flex h-12 min-w-0 items-center sm:h-16">
      <div className="h-px w-full bg-line" />
      {label ? (
        <span className="absolute top-[calc(50%+4px)] left-1/2 flex -translate-x-1/2 items-center gap-0.5 text-[10px] whitespace-nowrap text-ink-muted sm:text-[11px]">
          <Icon className="hidden size-3 sm:block" aria-hidden />
          {label}
        </span>
      ) : null}
    </div>
  );
}

const COLS =
  "grid-cols-[4.5rem_minmax(0,1fr)_4.5rem_minmax(0,1fr)_4.5rem] sm:grid-cols-[6rem_minmax(0,1fr)_6rem_minmax(0,1fr)_6rem]";

// Internet -> main -> satellite in one row of equal link segments. Several
// satellites wrap onto a row below the main node.
export function Topology({ nodes }: { nodes: readonly TopologyNode[] }) {
  const main = nodes.find((n) => n.role === "main");
  const sats = nodes.filter((n) => n.role !== "main");
  const one = sats.length === 1 ? sats[0]! : undefined;
  return (
    <div className="flex flex-col gap-4 py-2" data-testid="topology">
      <div className={`grid items-start ${COLS}`}>
        <Internet />
        <LinkLine />
        {main ? <NodeCard node={main} /> : <div />}
        {one ? (
          <>
            <LinkLine
              label={backhaulLabel(one)}
              icon={one.backhaul?.type === "wired" ? "wired" : "wireless"}
            />
            <NodeCard node={one} />
          </>
        ) : null}
      </div>
      {sats.length > 1 ? (
        <div className="flex flex-wrap justify-center gap-x-6 gap-y-3 border-t border-line pt-3">
          {sats.map((s) => (
            <div key={s.id} className="flex w-24 flex-col items-center gap-1">
              <NodeCard node={s} />
              <span className="flex items-center gap-0.5 text-[11px] text-ink-muted">
                {s.backhaul?.type === "wired" ? (
                  <Cable className="size-3" aria-hidden />
                ) : (
                  <Wifi className="size-3" aria-hidden />
                )}
                {backhaulLabel(s)}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
