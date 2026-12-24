import { createFileRoute } from "@tanstack/react-router";
import { SubPageBar } from "@/components/PageHeader";
import { IsolationCard } from "@/features/clients/IsolationCard";

export const Route = createFileRoute("/_app/more/device-isolation")({
  component: () => (
    <div>
      <SubPageBar title="Device Isolation" />
      <IsolationCard />
    </div>
  ),
});
