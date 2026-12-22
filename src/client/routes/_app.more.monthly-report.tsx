import { createFileRoute } from "@tanstack/react-router";
import { MonthlyReportScreen } from "@/features/report/MonthlyReportScreen";

export const Route = createFileRoute("/_app/more/monthly-report")({
  component: MonthlyReportScreen,
});
