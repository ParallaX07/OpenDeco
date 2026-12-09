import { createFileRoute } from "@tanstack/react-router";
import { WifiSettingsScreen } from "@/features/wifi/WifiSettingsScreen";

export const Route = createFileRoute("/_app/more/wifi-settings")({ component: WifiSettingsScreen });
