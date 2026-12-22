// When a weekly time next falls, in an IANA zone. A wall time skipped by a DST
// jump runs at the first minute after the gap; a repeated one runs once, the
// first time.

import { scheduleSaveSchema } from "../../../shared/schemas/schedules.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const hostZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

// The zone's wall clock at `at`, written as if it were UTC (to the minute).
function wallClock(zone: string): (at: number) => number {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (at) => {
    const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute);
  };
}

// The instant at which the zone's clock reads `wanted` (a wallClock value).
function instantOf(wall: (at: number) => number, wanted: number): number {
  // The offsets a day and a half either side cover both sides of a transition.
  const guesses = [wanted - 1.5 * DAY, wanted + 1.5 * DAY].map((t) => wanted - (wall(t) - t));
  const real = guesses.filter((t) => wall(t) === wanted);
  if (real.length > 0) return Math.min(...real);
  let t = Math.min(...guesses);
  while (wall(t) < wanted) t += MINUTE;
  return t;
}

// The first run strictly after `after`. `days`: 0 = Monday. `minutes`: after midnight.
export function nextRun(days: number[], minutes: number, zone: string, after: number): number {
  const wall = wallClock(zone);
  const today = Math.floor(wall(after) / DAY) * DAY;
  for (let i = -1; i <= 8; i++) {
    const date = today + i * DAY;
    if (!days.includes((new Date(date).getUTCDay() + 6) % 7)) continue;
    const at = instantOf(wall, date + minutes * MINUTE);
    if (at > after) return at;
  }
  throw new Error("a schedule needs at least one day");
}

// The weekdays of a stored schedule, or null when the row can't be used (an
// unknown action or zone, bad days or time: a hand-edited or newer database).
export function readDays(row: {
  action: string;
  daysJson: string;
  minutes: number;
  zone: string;
}): number[] | null {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: row.zone });
    const parsed = scheduleSaveSchema.safeParse({
      action: row.action,
      days: JSON.parse(row.daysJson),
      time: row.minutes,
    });
    return parsed.success ? parsed.data.days : null;
  } catch {
    return null;
  }
}
