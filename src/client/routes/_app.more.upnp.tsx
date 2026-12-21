import { createFileRoute } from "@tanstack/react-router";
import { UpnpScreen } from "@/features/lan/SwitchScreens";

export const Route = createFileRoute("/_app/more/upnp")({ component: UpnpScreen });
