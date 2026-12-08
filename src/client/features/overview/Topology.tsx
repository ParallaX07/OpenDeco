import type { NodeView } from "@shared/schemas/overview";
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

function backhaulLabel(n: NodeView): string {
  const b = n.backhaul;
  if (!b || b.type === "unknown") return "";
  if (b.type === "wired") return "Ethernet";
  return b.band ? `${b.band} GHz` : "Wi-Fi";
}

function Link({ node }: { node: NodeView }) {
  const label = backhaulLabel(node);
  const Icon = node.backhaul?.type === "wired" ? Cable : Wifi;
  return (
    <div className="flex min-w-8 flex-1 flex-col items-center gap-1">
      <div className="h-px w-full bg-line" />
      {label ? (
        <span className="flex items-center gap-1 text-[11px] whitespace-nowrap text-ink-muted">
          <Icon className="hidden size-3 sm:block" aria-hidden />
          {label}
        </span>
      ) : null}
    </div>
  );
}

function NodeCard({ node }: { node: NodeView }) {
  return (
    <div className="flex w-16 shrink-0 flex-col sm:w-24 items-center gap-1 text-center">
      <div className="relative">
        <Unit online={node.online} />
        <span
          className="absolute -top-1 -right-2 grid min-w-6 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-brand-fg tabular-nums"
          aria-label={`${node.clientCount} clients`}
        >
          {node.clientCount}
        </span>
      </div>
      <span className="w-full truncate text-[13px] font-medium">{node.name}</span>
      {node.role === "main" ? (
        <span className="rounded-full bg-tag-main px-2 py-0.5 text-[11px] font-medium text-tag-main-fg">
          Main
        </span>
      ) : (
        <span className="h-[18px]" aria-hidden />
      )}
    </div>
  );
}

// Internet -> main node -> satellites (stacked when there are several).
export function Topology({ nodes }: { nodes: readonly NodeView[] }) {
  const main = nodes.find((n) => n.role === "main");
  const sats = nodes.filter((n) => n.role !== "main");
  return (
    <div className="flex items-center justify-between gap-1 py-2" data-testid="topology">
      <div className="flex w-16 shrink-0 flex-col sm:w-24 items-center gap-1 text-center">
        <span className="grid size-12 place-items-center rounded-full bg-surface-2 sm:size-16 text-brand-ink">
          <Globe className="size-6 sm:size-8" aria-hidden />
        </span>
        <span className="text-[13px] font-medium">Internet</span>
        <span className="h-[18px]" aria-hidden />
      </div>
      <div className="h-px min-w-4 flex-1 bg-line" />
      {main ? <NodeCard node={main} /> : null}
      {sats.length ? (
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {sats.map((s) => (
            <div key={s.id} className="flex min-w-0 items-center gap-1">
              <Link node={s} />
              <NodeCard node={s} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
