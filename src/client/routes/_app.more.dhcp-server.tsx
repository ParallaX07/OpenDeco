import { createFileRoute } from "@tanstack/react-router";
import { DhcpServerScreen } from "@/features/lan/DhcpServerScreen";

export const Route = createFileRoute("/_app/more/dhcp-server")({
  component: DhcpServerScreen,
});
