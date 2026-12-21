import { createFileRoute } from "@tanstack/react-router";
import { DiagnosticsScreen } from "@/features/diagnostics/DiagnosticsScreen";

export const Route = createFileRoute("/_app/more/network-diagnostics")({
  component: DiagnosticsScreen,
});
