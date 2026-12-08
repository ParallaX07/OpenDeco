import { createFileRoute } from "@tanstack/react-router";
import { TabTitle } from "@/components/PageHeader";
import { ComingSoon } from "@/components/ComingSoon";

export const Route = createFileRoute("/_app/clients")({ component: Clients });

function Clients() {
  return (
    <div className="max-w-3xl">
      <TabTitle>Clients</TabTitle>
      <ComingSoon message="The client list is coming next." rows={6} />
    </div>
  );
}
