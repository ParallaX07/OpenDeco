import { createFileRoute } from "@tanstack/react-router";
import { PortForwardingScreen } from "@/features/lan/PortForwardingScreen";

export const Route = createFileRoute("/_app/more/port-forwarding")({
  component: PortForwardingScreen,
});
