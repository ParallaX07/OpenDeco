import { createFileRoute } from "@tanstack/react-router";
import { RebootScheduleScreen } from "@/features/nodes/RebootScheduleScreen";

export const Route = createFileRoute("/_app/more/reboot-schedule")({
  component: RebootScheduleScreen,
});
