import { createFileRoute } from "@tanstack/react-router";
import { LanIpScreen } from "@/features/lan/LanIpScreen";

export const Route = createFileRoute("/_app/more/lan-ip")({
  component: LanIpScreen,
});
