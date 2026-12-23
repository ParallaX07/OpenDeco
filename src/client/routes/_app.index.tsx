import { createFileRoute } from "@tanstack/react-router";
import { TabTitle } from "@/components/PageHeader";
import { Freshness, freshnessOf } from "@/components/Freshness";
import { OverviewView } from "@/features/overview/OverviewView";
import { useClients, useOverviewInternet, useOverviewNodes } from "@/hooks/useNetwork";

export const Route = createFileRoute("/_app/")({ component: Overview });

function Overview() {
  // Fetched in this order, and the server sends the newest request's reads first: the Decos,
  // the card most looked at, are asked for last so they come first.
  const internet = useOverviewInternet();
  const clients = useClients();
  const nodes = useOverviewNodes();
  return (
    <div>
      <TabTitle>Overview</TabTitle>
      <Freshness {...freshnessOf(internet, clients, nodes)} />
      <OverviewView internet={internet} nodes={nodes} clients={clients} />
    </div>
  );
}
