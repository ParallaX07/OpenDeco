import { createFileRoute } from "@tanstack/react-router";
import { TabTitle } from "@/components/PageHeader";
import { Freshness } from "@/components/Freshness";
import { Unavailable } from "@/components/shell/Unavailable";
import { Skeleton } from "@/components/ui/skeleton";
import { OverviewView } from "@/features/overview/OverviewView";
import { useClients, useOverview } from "@/hooks/useNetwork";

export const Route = createFileRoute("/_app/")({ component: Overview });

function Overview() {
  const overview = useOverview();
  const clients = useClients();
  const o = overview.data;
  return (
    <div>
      <TabTitle>Overview</TabTitle>
      <Freshness
        readAt={o?.readAt}
        stale={o?.stale || overview.isError}
        refreshing={o?.refreshing && !overview.isError}
      />
      {o ? (
        <OverviewView
          overview={o}
          clients={clients.data?.clients ?? []}
          clientsLoading={clients.isPending}
        />
      ) : overview.isPending ? (
        <div className="grid gap-3 lg:grid-cols-[2fr_1fr] lg:gap-4" aria-busy="true">
          <Skeleton className="h-80 rounded-2xl" />
          <div className="grid gap-3 lg:gap-4">
            <Skeleton className="h-20 rounded-2xl" />
            <Skeleton className="h-56 rounded-2xl " />
          </div>
        </div>
      ) : (
        <Unavailable error={overview.error} />
      )}
    </div>
  );
}
