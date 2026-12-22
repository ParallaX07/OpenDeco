import { createFileRoute } from "@tanstack/react-router";
import { EcoScreen } from "@/features/wifi/EcoScreen";

export const Route = createFileRoute("/_app/more/eco-mode")({ component: EcoScreen });
