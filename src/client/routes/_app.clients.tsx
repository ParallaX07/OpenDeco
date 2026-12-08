import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { TabTitle } from "@/components/PageHeader";
import { Freshness } from "@/components/Freshness";
import { Unavailable } from "@/components/shell/Unavailable";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { ClientDetail } from "@/features/clients/ClientDetail";
import { ClientList } from "@/features/clients/ClientList";
import { useClients } from "@/hooks/useNetwork";
import { useIsDesktop } from "@/hooks/useIsDesktop";

// ?mac= selects a client, so the detail is linkable and survives a reload.
export const Route = createFileRoute("/_app/clients")({
  validateSearch: z.object({ mac: z.string().optional() }),
  component: Clients,
});

function ListSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl bg-surface" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex h-14 items-center gap-3 border-b border-line px-4">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ))}
    </div>
  );
}

function Clients() {
  const { mac } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const desktop = useIsDesktop();
  const { data, error, isPending } = useClients();
  const selected = data?.clients.find((c) => c.mac.toLowerCase() === mac?.toLowerCase());
  const close = () => void navigate({ search: {}, replace: true });

  return (
    <div>
      <TabTitle>Clients</TabTitle>
      <Freshness readAt={data?.readAt} stale={data?.stale} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          {isPending ? (
            <ListSkeleton />
          ) : data ? (
            <ClientList clients={data.clients} selectedMac={mac} />
          ) : (
            <Unavailable error={error} />
          )}
        </div>
        {desktop ? (
          <aside className="min-h-80 rounded-2xl bg-surface p-4" aria-label="Client detail">
            {selected ? (
              <ClientDetail client={selected} />
            ) : (
              <p className="py-10 text-center text-sm text-ink-muted">
                Select a client to see its details.
              </p>
            )}
          </aside>
        ) : (
          <Sheet open={selected !== undefined} onOpenChange={(open) => !open && close()}>
            <SheetContent>
              <SheetTitle className="sr-only">Client detail</SheetTitle>
              {selected ? <ClientDetail client={selected} /> : null}
            </SheetContent>
          </Sheet>
        )}
      </div>
    </div>
  );
}
