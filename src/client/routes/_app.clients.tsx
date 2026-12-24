import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Ban, ListChecks } from "lucide-react";
import { Suspense, useState } from "react";
import { z } from "zod";
import { TabTitle } from "@/components/PageHeader";
import { Freshness } from "@/components/Freshness";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemGroup, ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { ClientList } from "@/features/clients/ClientList";
import { ClearAll, IsolationCard } from "@/features/clients/IsolationCard";
import { useClientIpv6, useClients } from "@/hooks/useNetwork";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { BulkBar, ClientDetail, ClientSheet } from "@/features/clients/lazyParts";

// ?mac= selects a client, so the detail is linkable and survives a reload.
export const Route = createFileRoute("/_app/clients")({
  validateSearch: z.object({ mac: z.string().optional() }),
  component: Clients,
});

function ListSkeleton() {
  return (
    <ItemGroup
      className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface"
      aria-busy="true"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <Item key={i} size="row">
          <ItemMedia variant="circle">
            <Skeleton className="size-10 rounded-full" />
          </ItemMedia>
          <Skeleton className="h-4 w-1/2" />
        </Item>
      ))}
    </ItemGroup>
  );
}

function Clients() {
  const { mac } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const desktop = useIsDesktop();
  const { data, error, isPending } = useClients();
  const ipv6 = useClientIpv6();
  const selected = data?.clients.find((c) => c.mac.toLowerCase() === mac?.toLowerCase());
  const close = () => void navigate({ search: {}, replace: true });
  // The MACs picked for a bulk action; null while not picking.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const toggle = (m: string) =>
    setPicked((set) => {
      const next = new Set(set);
      if (!next.delete(m)) next.add(m);
      return next;
    });

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <TabTitle>Clients</TabTitle>
        <Button
          variant={picked ? "secondary" : "ghost"}
          size="icon-touch"
          className="ml-auto"
          onClick={() => setPicked((set) => (set ? null : new Set()))}
          aria-label="Select clients"
          aria-pressed={picked !== null}
        >
          <ListChecks aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon-touch"
          nativeButton={false}
          render={<Link to="/more/block-list" />}
          aria-label="Block list"
        >
          <Ban aria-hidden />
        </Button>
      </div>
      <Freshness
        readAt={data?.readAt}
        stale={data?.stale || !!error}
        refreshing={data?.refreshing && !error}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          {isPending ? (
            <ListSkeleton />
          ) : data ? (
            <div className="flex flex-col gap-3">
              <ClientList
                clients={data.clients}
                ipv6={ipv6.data}
                selectedMac={mac}
                offlineAction={picked ? null : <ClearAll />}
                picking={picked ? { picked, toggle } : undefined}
              />
              {picked ? (
                <Suspense fallback={null}>
                  <BulkBar
                    picked={data.clients.filter((c) => picked.has(c.mac))}
                    onDone={() => setPicked(null)}
                  />
                </Suspense>
              ) : (
                <IsolationCard />
              )}
            </div>
          ) : (
            <Unavailable error={error} />
          )}
        </div>
        {desktop ? (
          <Card role="complementary" aria-label="Client detail" className="min-h-80">
            <CardContent>
              {selected ? (
                <Suspense fallback={<Skeleton className="h-96 rounded-xl" />}>
                  <ClientDetail key={selected.mac} client={selected} />
                </Suspense>
              ) : (
                <Empty className="py-10">
                  <EmptyDescription className="text-ink-muted">
                    Select a client to see its details.
                  </EmptyDescription>
                </Empty>
              )}
            </CardContent>
          </Card>
        ) : (
          <ClientSheet
            open={selected !== undefined}
            onOpenChange={(open) => !open && close()}
            client={selected}
            readAt={data?.readAt}
            stale={data?.stale || !!error}
            refreshing={data?.refreshing && !error}
          />
        )}
      </div>
    </div>
  );
}
