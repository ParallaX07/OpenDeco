import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { queryKeys } from "@shared/query-keys";
import { healthSchema } from "@shared/schemas/health";
import { SubPageBar } from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Item, ItemGroup, ItemTitle } from "@/components/ui/item";
import { api } from "@/lib/api";
import { writesLabel } from "@/lib/format";

export const Route = createFileRoute("/_app/more/about")({ component: About });

function Row({ label, value }: { label: string; value: string }) {
  return (
    <Item size="row" className="justify-between gap-4">
      <ItemTitle className="line-clamp-none text-base">{label}</ItemTitle>
      <span className="min-w-16 text-right text-sm text-ink-muted tabular-nums">{value}</span>
    </Item>
  );
}

function About() {
  const { data } = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => api("/api/health", healthSchema),
  });
  return (
    <div className="max-w-160">
      <SubPageBar title="About" />
      <div className="mt-2 flex flex-col gap-3">
        <Card>
          <CardContent>
            <h2 className="text-2xl font-bold tracking-tight">Deco Panel</h2>
            <p className="mt-2 text-sm text-ink-muted">
              An unofficial local control panel for a TP-Link Deco mesh. It is not affiliated with,
              endorsed by or supported by TP-Link.
            </p>
            <p className="mt-2 text-sm text-ink-muted">
              It runs on your home network only and talks to the Deco over the LAN. It never
              contacts TP-Link's cloud.
            </p>
          </CardContent>
        </Card>
        <ItemGroup
          aria-label="Server"
          className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface"
        >
          <Row label="Deco mode" value={data?.decoMode ?? "…"} />
          <Row label="Writes" value={data ? writesLabel(data.writes) : "…"} />
        </ItemGroup>
        <p className="px-1 text-[13px] text-ink-muted">
          "fake" means the panel is talking to a built-in test Deco. Writes are off unless a feature
          area is enabled on the server.
        </p>
      </div>
    </div>
  );
}
