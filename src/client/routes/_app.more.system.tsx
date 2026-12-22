import { createFileRoute } from "@tanstack/react-router";
import { SystemScreen } from "@/features/nodes/SystemScreen";

export const Route = createFileRoute("/_app/more/system")({ component: SystemScreen });
