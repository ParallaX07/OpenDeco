import { createFileRoute } from "@tanstack/react-router";
import { StaticRoutingScreen } from "@/features/lan/StaticRoutingScreen";

export const Route = createFileRoute("/_app/more/static-routing")({
  component: StaticRoutingScreen,
});
