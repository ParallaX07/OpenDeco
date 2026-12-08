import type { OverviewView as Overview } from "@shared/schemas/overview";
import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { ClientRow } from "@/features/clients/ClientRow";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Item, ItemGroup, ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { connectionTypeLabel, formatSpeed } from "@/lib/format";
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
  return (
    <Card role="region" aria-label="Internet connection">
      <CardContent>
        <div className="text-[13px] text-ink-muted">Internet · {connectionTypeLabel(wan.type)}</div>
        <div className="-mb-2 flex min-h-11 items-center justify-between gap-2">
          <span className="font-mono text-[17px] font-semibold tabular-nums" data-testid="wan-ip">
            {!wan.ip ? "n/a" : shown ? wan.ip : "•••.•••.•••.•••"}
          </span>
          {wan.ip ? (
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
      <Card role="region" aria-label="Network status">
        <CardContent>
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
        </CardContent>
      </Card>
      <div className="grid gap-3 lg:gap-4">
        <WanCard wan={o.wan} />
        <Card role="region" aria-label="Online clients" className="gap-0 py-0">
          <Item
            size="row"
            render={<Link to="/clients" search={{}} />}
            className="min-h-12 justify-between text-[15px] font-semibold hover:bg-surface-2"
          >
            Online Clients ({o.clients.online})
            <ChevronRight className="size-5 text-ink-muted" aria-hidden />
          </Item>
          <ItemGroup className="gap-0">
            {clientsLoading && online.length === 0
              ? Array.from({ length: Math.min(o.clients.online, ONLINE_ROWS) }, (_, i) => (
                  <Item key={i} size="row" aria-hidden>
                    <ItemMedia variant="circle">
                      <Skeleton className="size-10 rounded-full" />
                    </ItemMedia>
                    <Skeleton className="h-4 w-1/2" />
                  </Item>
                ))
              : online.slice(0, ONLINE_ROWS).map((c) => <ClientRow key={c.mac} client={c} />)}
          </ItemGroup>
        </Card>
      </div>
    </div>
  );
}
