import { createFileRoute } from "@tanstack/react-router";
import { LedScreen } from "@/features/nodes/LedScreen";

export const Route = createFileRoute("/_app/more/led-control")({ component: LedScreen });
