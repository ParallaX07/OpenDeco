import type { OverviewInternetView, OverviewNodesView } from "@shared/schemas/overview";
import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Unavailable } from "@/components/shell/Unavailable";
import { ClientRow } from "@/features/clients/ClientRow";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Item, ItemGroup, ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { connectionTypeLabel, formatSpeed } from "@/lib/format";
import { Topology } from "./Topology";

const ONLINE_ROWS = 5;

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

function WanCard({ wan }: { wan: OverviewInternetView["wan"] | undefined }) {
  const [shown, setShown] = useState(false);
  return (
    <Card role="region" aria-label="Internet connection" aria-busy={!wan}>
      <CardContent>
        <div className="text-[13px] text-ink-muted">
          Internet{wan ? ` · ${connectionTypeLabel(wan.type)}` : ""}
        </div>
        <div className="-mb-2 flex min-h-11 items-center justify-between gap-2">
          {wan ? (
            <span className="font-mono text-[17px] font-semibold tabular-nums" data-testid="wan-ip">
              {!wan.ip ? "n/a" : shown ? wan.ip : "•••.•••.•••.•••"}
            </span>
          ) : (
            <Skeleton className="h-5 w-40" />
          )}
          {wan?.ip ? (
            <Button
              variant="ghost"
              size="icon-touch"
              className="-mr-2 text-ink-muted"
              onClick={() => setShown((s) => !s)}
              aria-label={shown ? "Hide WAN IP" : "Show WAN IP"}
              aria-pressed={shown}
            >
              {shown ? <EyeOff /> : <Eye />}
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function Speed(p: {
  label: string;
  arrow: string;
  tone: string;
  value: number | null | undefined;
}) {
  return (
    <div className="flex-1 text-center">
      <div className="text-[12px] text-ink-muted">{p.label}</div>
      {p.value === undefined ? (
        <div className="flex h-7 items-center justify-center">
          <Skeleton className="h-5 w-20 bg-surface" />
        </div>
      ) : (
        <div className={`text-lg font-semibold ${p.tone}`}>
          {p.arrow} {p.value === null ? "n/a" : formatSpeed(p.value)}
        </div>
      )}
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
  return (
    <div className="grid gap-3 lg:grid-cols-[2fr_1fr] lg:items-start lg:gap-4">
      <Card role="region" aria-label="Network status">
        <CardContent>
          <div className="flex h-6 items-center gap-2">
            {statusPending ? (
              <Skeleton className="h-4 w-48" />
            ) : (
              <>
                <span
                  className={`size-2.5 rounded-full ${DOT[status?.tone ?? "warn"]}`}
                  aria-hidden
                />
                <span className="text-[15px] font-medium" data-testid="status-text">
                  {status?.text ?? "Status unknown."}
                </span>
              </>
            )}
          </div>
          <div
            className="mt-3 flex rounded-xl bg-surface-2 py-2 tabular-nums"
            aria-label="Live speed"
          >
            <Speed label="Download" arrow="↓" tone="text-down" value={speed("downKBps")} />
            <Speed label="Upload" arrow="↑" tone="text-up" value={speed("upKBps")} />
          </div>
          {nodes.data ? (
            <Topology
              nodes={nodes.data.nodes.map((n) => ({
                ...n,
                clientCount: online?.filter((c) => c.nodeId === n.id).length,
              }))}
            />
          ) : nodes.isPending ? (
            <div className="py-2">
              <Skeleton className="h-[91px] w-full rounded-xl sm:h-28" />
            </div>
          ) : (
            <Unavailable error={nodes.error} />
          )}
        </CardContent>
      </Card>
      <div className="grid gap-3 lg:gap-4">
        {failed(internet) ? (
          <Unavailable error={internet.error} />
        ) : (
          <WanCard wan={internet.data?.wan} />
        )}
        {failed(clients) ? (
          <Unavailable error={clients.error} />
        ) : (
          <Card role="region" aria-label="Online clients" className="gap-0 py-0">
            <Item
              size="row"
              render={<Link to="/clients" search={{}} />}
              className="min-h-12 justify-between text-[15px] font-semibold hover:bg-surface-2"
            >
              {online ? `Online Clients (${online.length})` : "Online Clients"}
              <ChevronRight className="size-5 text-ink-muted" aria-hidden />
            </Item>
            <ItemGroup className="gap-0">
              {online
                ? online.slice(0, ONLINE_ROWS).map((c) => <ClientRow key={c.mac} client={c} />)
                : Array.from({ length: ONLINE_ROWS }, (_, i) => (
                    <Item key={i} size="row" aria-hidden>
                      <ItemMedia variant="circle">
                        <Skeleton className="size-10 rounded-full" />
                      </ItemMedia>
                      <Skeleton className="h-4 w-1/2" />
                    </Item>
                  ))}
            </ItemGroup>
          </Card>
        )}
      </div>
    </div>
  );
}
