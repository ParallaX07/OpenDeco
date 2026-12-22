import { minutesToTime, WEEKDAYS } from "@shared/schemas/nodes";
import { SCHEDULE_ACTION_LABELS, type ScheduleAction } from "@shared/schemas/schedules";

// "Block Living room TV", "Turn Guest Network off".
export function actionText(action: ScheduleAction, targetName: string | null): string {
  if (action === "block") return `Block ${targetName ?? "a client"}`;
  if (action === "unblock") return `Unblock ${targetName ?? "a client"}`;
  return SCHEDULE_ACTION_LABELS[action];
}

export function daysText(days: readonly number[]): string {
  const d = days.toSorted((a, b) => a - b).join();
  if (d === "0,1,2,3,4,5,6") return "Every day";
  return days
    .toSorted((a, b) => a - b)
    .map((i) => WEEKDAYS[i]!.slice(0, 3))
    .join(", ");
}

export const whenText = (days: readonly number[], time: number, zone: string) =>
  `${daysText(days)} at ${minutesToTime(time)} (${zone})`;
