import { createFileRoute } from "@tanstack/react-router";
import { SchedulesScreen } from "@/features/schedules/SchedulesScreen";

export const Route = createFileRoute("/_app/more/schedules")({ component: SchedulesScreen });
