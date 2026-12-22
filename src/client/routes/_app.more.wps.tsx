import { createFileRoute } from "@tanstack/react-router";
import { WpsScreen } from "@/features/wifi/WpsScreen";

export const Route = createFileRoute("/_app/more/wps")({ component: WpsScreen });
