import type { BandChannel } from "@shared/schemas/optimization";

const channel = (b: BandChannel | undefined) =>
  b?.channel == null ? "unknown" : `Channel ${b.channel}`;

// A band whose switch is off reads "Off" (never "perfect"), with the channel it still has.
const off = (b: BandChannel | undefined, text: string) =>
  b?.enabled !== false ? text : b.channel == null ? "Off" : `Off · ${text}`;

export function bandValue(band: BandChannel, scanning: boolean): string {
  if (band.enabled !== false && scanning) return "Detecting...";
  return off(band, channel(band));
}

export const resultValue = (before: BandChannel, after: BandChannel | undefined): string =>
  off(
    after,
    after?.channel === before.channel
      ? `${channel(after)}, unchanged`
      : `${channel(before)} → ${channel(after)}`,
  );
