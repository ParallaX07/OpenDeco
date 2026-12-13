import { createFileRoute } from "@tanstack/react-router";
import { Ipv4SettingsScreen } from "@/features/wan/Ipv4SettingsScreen";

export const Route = createFileRoute("/_app/more/internet-ipv4-settings")({
  component: Ipv4SettingsScreen,
});
