import { createFileRoute } from "@tanstack/react-router";
import { OptimizationScreen } from "@/features/optimization/OptimizationScreen";

export const Route = createFileRoute("/_app/more/network-optimization")({
  component: OptimizationScreen,
});
