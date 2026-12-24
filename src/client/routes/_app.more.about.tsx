import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { queryKeys } from "@shared/query-keys";
import { healthSchema } from "@shared/schemas/health";
import { SubPageBar } from "@/components/PageHeader";
import { Item, ItemContent, ItemTitle } from "@/components/ui/item";
import { Card, InfoRow } from "@/features/ipv6/rows";
import { api } from "@/lib/api";
import { writesLabel } from "@/lib/format";

export const Route = createFileRoute("/_app/more/about")({ component: About });

function About() {
  const { data } = useQuery({
    queryKey: queryKeys.health,
    queryFn: () => api("/api/health", healthSchema),
  });
  return (
    <div>
      <SubPageBar title="About" />
      <div className="flex flex-col gap-3">
        <h2 className="pt-2 text-[26px] leading-8 font-[550] tracking-[-0.025em]">Deco Panel</h2>
        <p className="text-[15px]">
          An unofficial local control panel for a TP-Link Deco mesh. It is not affiliated with,
          endorsed by or supported by TP-Link.
        </p>
        <p className="text-[13px] text-ink-muted">It never contacts TP-Link's cloud.</p>
        <section aria-label="Server" className="pt-4">
          <Card>
            <InfoRow label="Deco mode" value={data?.decoMode ?? "…"} />
            {/* A long list of areas: under its label, wrapped at the commas. */}
            <Item size="row">
              <ItemContent>
                <ItemTitle>Writes</ItemTitle>
                <p className="text-[13px] text-ink-muted">
                  {data ? writesLabel(data.writes) : "…"}
                </p>
              </ItemContent>
            </Item>
          </Card>
        </section>
      </div>
    </div>
  );
}
