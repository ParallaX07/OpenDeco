import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Ban, ListChecks } from "lucide-react";
import { Suspense, useState } from "react";
import { z } from "zod";
import { TabTitle } from "@/components/PageHeader";
import { Freshness } from "@/components/Freshness";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemGroup, ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { ClientList } from "@/features/clients/ClientList";
import { groupClass } from "@/features/ipv6/rows";
import { ClearAll, IsolationCard } from "@/features/clients/IsolationCard";
import { useClientIpv6, useClients } from "@/hooks/useNetwork";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { BulkBar, ClientDetail, ClientSheet } from "@/features/clients/lazyParts";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";

// ?mac= selects a client, so the detail is linkable and survives a reload.
export const Route = createFileRoute("/_app/clients")({
  validateSearch: z.object({ mac: z.string().optional() }),
  component: Clients,
});

// Rows as tall as a client row (name, node, address), so the list arrives in place.
function ListSkeleton() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <Skeleton className="h-12 w-full rounded-lg" />
      <div className="flex h-10 items-end border-b border-line pt-3 pb-2">
        <Skeleton className="h-4 w-32" />
      </div>
      <ItemGroup className={cn(groupClass, "-mt-3")}>
        {Array.from({ length: 6 }, (_, i) => (
          <Item key={i} size="row" className="h-19">
            <ItemMedia variant="icon">
              <Skeleton className="size-5" />
            </ItemMedia>
            <Skeleton className="h-4 w-1/2" />
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}

function Clients() {
  const { mac } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const desktop = useIsDesktop();
  const { data, error, isPending } = useClients();
  const ipv6 = useClientIpv6();
  const entrance = useEntrance(!!data);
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
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-8">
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
                entrance={entrance}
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
          <div
            role="complementary"
            aria-label="Client detail"
            className="min-h-80 min-w-0 border-l border-line pl-8"
          >
            {selected ? (
              <Suspense fallback={<Skeleton className="h-96" />}>
                <div className="max-w-xl">
                  <ClientDetail key={selected.mac} client={selected} />
                </div>
              </Suspense>
            ) : (
              <Empty className="py-10">
                <EmptyDescription>Select a client.</EmptyDescription>
              </Empty>
            )}
          </div>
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
