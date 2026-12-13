import { createFileRoute } from "@tanstack/react-router";
import { WanPortScreen } from "@/features/wan/AdvancedScreens";

export const Route = createFileRoute("/_app/more/wan-port")({ component: WanPortScreen });
