import { createFileRoute } from "@tanstack/react-router";
import { IptvScreen } from "@/features/wan/AdvancedScreens";

export const Route = createFileRoute("/_app/more/iptv-vlan")({ component: IptvScreen });
