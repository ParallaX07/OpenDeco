import type { OverviewNodesView } from "@shared/schemas/overview";
import { Link } from "@tanstack/react-router";
import { Badge } from "@/components/ui/badge";
import { Globe } from "lucide-react";

// Our own simple drawing of a round mesh unit: a disc with a soft ring and a
// status dot. Not TP-Link artwork.
function Unit({ online }: { online: boolean }) {
  return (
    <svg viewBox="0 0 48 48" className="size-12" aria-hidden>
      <circle cx="24" cy="24" r="23" className="fill-none stroke-ink" strokeWidth="1" />
      <circle cx="24" cy="24" r="4" className={online ? "fill-ok" : "fill-danger"} />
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
            className="absolute -top-1 -right-2 h-5.5 min-w-5.5 border-ink px-1 text-xs font-semibold tabular-nums"
            aria-label={`${node.clientCount} clients`}
          >
            {node.clientCount}
          </Badge>
        )}
      </div>
      <span className="line-clamp-2 w-full text-[13px] leading-tight font-[550] break-words">
        {node.name}
      </span>
      {node.role === "main" ? (
        <Badge variant="main" className="h-auto">
          Main
        </Badge>
      ) : null}
    </Link>
  );
}

function Internet() {
  return (
    <div className="flex min-w-0 flex-col items-center gap-1 text-center">
      <span className="grid size-12 place-items-center">
        <Globe className="size-7" aria-hidden />
      </span>
      <span className="text-[13px] font-[550]">Internet</span>
    </div>
  );
}

// A link segment: the line is centred on the units (their middle), the
// backhaul label sits centred under it.
function LinkLine({ label }: { label?: string }) {
  return (
    <div className="relative flex h-12 min-w-0 items-center">
      <div className="h-px w-full bg-ink-muted" />
      {label ? (
        <span className="absolute top-[calc(50%+4px)] left-1/2 -translate-x-1/2 text-xs whitespace-nowrap text-ink-muted">
          {label}
        </span>
      ) : null}
    </div>
  );
}

const COLS = "grid-cols-[4.5rem_minmax(0,1fr)_4.5rem_minmax(0,1fr)_4.5rem]";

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
            <LinkLine label={backhaulLabel(one)} />
            <NodeCard node={one} />
          </>
        ) : null}
      </div>
      {sats.length > 1 ? (
        <div className="flex flex-wrap justify-center gap-x-6 gap-y-3 border-t border-line pt-3">
          {sats.map((s) => (
            <div key={s.id} className="flex w-24 flex-col items-center gap-1">
              <NodeCard node={s} />
              <span className="text-xs text-ink-muted">{backhaulLabel(s)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
