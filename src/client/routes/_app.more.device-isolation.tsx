import { createFileRoute } from "@tanstack/react-router";
import { SubPageBar } from "@/components/PageHeader";
import { IsolationCard } from "@/features/clients/IsolationCard";

export const Route = createFileRoute("/_app/more/device-isolation")({
  component: () => (
    <div className="max-w-160">
      <SubPageBar title="Device Isolation" />
      <IsolationCard />
    </div>
  ),
});
