import { createFileRoute } from "@tanstack/react-router";
import { ConnectionHistoryScreen } from "@/features/diagnostics/ConnectionHistoryScreen";

export const Route = createFileRoute("/_app/more/connection-history")({
  component: ConnectionHistoryScreen,
});
