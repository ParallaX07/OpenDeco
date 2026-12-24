import type { OverviewInternetView, OverviewNodesView } from "@shared/schemas/overview";
import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Eye, EyeOff, Globe } from "lucide-react";
import { useState } from "react";
import { Unavailable } from "@/components/shell/Unavailable";
import { ClientRow } from "@/features/clients/ClientRow";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { connectionTypeLabel, formatSpeed } from "@/lib/format";
import { groupClass } from "@/features/ipv6/rows";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { Topology } from "./Topology";

const ONLINE_ROWS = 5;
// The desktop column beside the status has room for more.
const DESKTOP_ROWS = 8;

type Internet = OverviewInternetView["internet"];
type Node = OverviewNodesView["nodes"][number];

// Null while what is missing could still be bad news.
export function statusText(
  internet: Internet | undefined,
  nodes: readonly Node[] | undefined,
): { text: string; tone: "ok" | "warn" | "danger" } | null {
  if (internet?.status === "offline") return { text: "The internet is down.", tone: "danger" };
  const down = nodes?.find((n) => !n.online);
  if (down) return { text: `${down.name} is offline.`, tone: "warn" };
  if (internet?.status === "unknown") return { text: "Internet status unknown.", tone: "warn" };
  return internet && nodes ? { text: "Everything looks good.", tone: "ok" } : null;
}

const DOT = { ok: "bg-ok", warn: "bg-warn", danger: "bg-danger" } as const;

const EYE = "col-start-1 row-start-1 transition-[opacity,filter] duration-(--dur-in) ease-out";

function WanRow({ wan }: { wan: OverviewInternetView["wan"] | undefined }) {
  const [shown, setShown] = useState(false);
  return (
    <ItemGroup
      className={groupClass}
      role="region"
      aria-label="Internet connection"
      aria-busy={!wan}
    >
      <Item size="row">
        <ItemMedia variant="icon">
          <Globe aria-hidden />
        </ItemMedia>
        <ItemContent className="min-w-0 gap-0">
          <span className="text-[13px] text-ink-muted">
            Internet{wan ? ` · ${connectionTypeLabel(wan.type)}` : ""}
          </span>
          {wan ? (
            <span className="h-6 text-[17px] font-[550] tabular-nums" data-testid="wan-ip">
              {/* Keyed, so revealing wipes the address in from the left. */}
              <span
                key={String(shown)}
                className={cn(
                  "inline-block break-all",
                  shown &&
                    "[clip-path:inset(0)] transition-[clip-path] duration-(--dur-move) ease-out starting:[clip-path:inset(0_100%_0_0)]",
                )}
              >
                {!wan.ip ? "n/a" : shown ? wan.ip : "•••.•••.•••.•••"}
              </span>
            </span>
          ) : (
            <span className="flex h-6 items-center">
              <Skeleton className="h-4 w-40" />
            </span>
          )}
        </ItemContent>
        {wan?.ip ? (
          <ItemActions>
            <Button
              variant="ghost"
              size="icon-touch"
              className="-mr-3 text-ink-muted"
              onClick={() => setShown((s) => !s)}
              aria-label={shown ? "Hide WAN IP" : "Show WAN IP"}
              aria-pressed={shown}
            >
              <span className="grid" aria-hidden>
                <Eye className={cn(EYE, "size-5", shown && "opacity-0 blur-[2px]")} />
                <EyeOff className={cn(EYE, "size-5", !shown && "opacity-0 blur-[2px]")} />
              </span>
            </Button>
          </ItemActions>
        ) : null}
      </Item>
    </ItemGroup>
  );
}

function Speed(p: { label: string; value: number | null | undefined }) {
  const [amount, unit] =
    p.value === undefined || p.value === null ? ["n/a"] : formatSpeed(p.value).split(" ");
  return (
    <div className="min-w-0">
      <div className="text-[13px] text-ink-muted">{p.label}</div>
      <div className="h-13 leading-13 whitespace-nowrap tabular-nums">
        {p.value === undefined ? (
          <Skeleton className="mt-2 h-9 w-24" />
        ) : (
          <>
            <span className="text-[44px] font-[350] tracking-[-0.045em]">{amount}</span>{" "}
            {unit ? <span className="text-base">{unit}</span> : null}
          </>
        )}
      </div>
    </div>
  );
}

// One card's query: what it has so far, and why it has nothing.
type CardQuery<T> = { data?: T; error: unknown; isPending: boolean };

export function OverviewView({
  internet,
  nodes,
  clients,
}: {
  internet: CardQuery<OverviewInternetView>;
  nodes: CardQuery<OverviewNodesView>;
  clients: CardQuery<{ clients: readonly ClientView[] }>;
}) {
  const rows = useIsDesktop() ? DESKTOP_ROWS : ONLINE_ROWS;
  const entrance = useEntrance(!!clients.data);
  const failed = (q: CardQuery<unknown>) => !q.data && !q.isPending;
  if (failed(internet) && failed(nodes) && failed(clients)) {
    return <Unavailable error={internet.error} />;
  }
  const list = clients.data?.clients;
  const online = list
    ?.filter((c) => c.online)
    .toSorted(
      (a, b) => (b.downKBps ?? 0) + (b.upKBps ?? 0) - ((a.downKBps ?? 0) + (a.upKBps ?? 0)),
    );
  // null: the speed read is missing. undefined: not in yet.
  const speed = (key: "downKBps" | "upKBps") =>
    !online
      ? clients.isPending
        ? undefined
        : null
      : online.some((c) => c[key] === null)
        ? null
        : online.reduce((sum, c) => sum + c[key]!, 0);
  const status = statusText(internet.data?.internet, nodes.data?.nodes);
  // Still waiting for the half that decides the status line.
  const statusPending = !status && (internet.isPending || nodes.isPending);
  const tone = status?.tone ?? "warn";
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,4fr)] lg:items-start lg:gap-12">
      <div className="flex min-w-0 flex-col gap-4">
        <section aria-label="Network status" className="flex flex-col gap-4">
          <div className="flex min-h-7 items-center gap-2">
            {statusPending ? (
              <Skeleton className="h-4 w-48" />
            ) : (
              <>
                <span className={cn("size-2.5 shrink-0 rounded-full", DOT[tone])} aria-hidden />
                <span className="min-w-0 text-[19px] break-words" data-testid="status-text">
                  {status?.text ?? "Status unknown."}
                </span>
              </>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4" aria-label="Live speed">
            <Speed label="Download" value={speed("downKBps")} />
            <Speed label="Upload" value={speed("upKBps")} />
          </div>
          <div className="lg:border-t lg:border-line lg:pt-4">
            {nodes.data ? (
              <Topology
                nodes={nodes.data.nodes.map((n) => ({
                  ...n,
                  clientCount: online?.filter((c) => c.nodeId === n.id).length,
                }))}
              />
            ) : nodes.isPending ? (
              <div className="py-2">
                <Skeleton className="h-[91px] w-full" />
              </div>
            ) : (
              <Unavailable error={nodes.error} />
            )}
          </div>
        </section>
        {failed(internet) ? (
          <Unavailable error={internet.error} />
        ) : (
          <WanRow wan={internet.data?.wan} />
        )}
      </div>
      {failed(clients) ? (
        <Unavailable error={clients.error} />
      ) : (
        <section aria-label="Online clients" className="min-w-0">
          <ItemGroup className={groupClass}>
            <Item
              size="row"
              render={<Link to="/clients" search={{}} />}
              className="min-h-11 justify-between text-sm font-medium text-ink-muted"
            >
              {online ? `Online Clients (${online.length})` : "Online Clients"}
              <ChevronRight className="size-5" aria-hidden />
            </Item>
          </ItemGroup>
          <ItemGroup className={cn(groupClass, entrance)}>
            {online
              ? online.slice(0, rows).map((c) => <ClientRow key={c.mac} client={c} />)
              : Array.from({ length: rows }, (_, i) => (
                  <Item key={i} size="row" className="h-[3.625rem]" aria-hidden>
                    <ItemMedia variant="icon">
                      <Skeleton className="size-5" />
                    </ItemMedia>
                    <Skeleton className="h-4 w-1/2" />
                  </Item>
                ))}
          </ItemGroup>
        </section>
      )}
    </div>
  );
}
