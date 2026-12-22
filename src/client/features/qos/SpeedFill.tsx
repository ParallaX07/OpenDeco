// "Use speed test" in the bandwidth editor: fills the two fields from the panel's own speed test.
// It never saves: that stays the user's Save, the typed word and Keep Changes / Revert.

import { SPEED_TEST_RECENT_MS } from "@shared/polling";
import type { SpeedTestResult } from "@shared/schemas/diagnostics";
import { QOS_MAX_MBPS, QOS_MIN_MBPS, type BandwidthForm, type QosView } from "@shared/schemas/qos";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatClock, formatDate } from "@/lib/format";
import { notConfigured, useRunSpeedTest, useSpeedTests } from "../diagnostics/useSpeedOnu";

// A little under the line's speed, so the queue builds in the Deco, where priority works.
const SHARE = 0.9;
// A speed at or under this much of the QoS limit may be the limit and not the line: 90% of it
// would lower the limit a little on every use. Under 1 / SHARE, so a line that fast still fills.
const CAPPED = 1.1;

type Qos = NonNullable<QosView["bandwidth"]>;

export type SpeedFill = { values: Partial<BandwidthForm>; text: string };

export function speedFill(result: SpeedTestResult, qos: Qos): SpeedFill {
  const values: Partial<BandwidthForm> = {};
  const skipped: string[] = [];
  const capped: string[] = [];
  const one = (key: keyof BandwidthForm, label: string, measured: number | null, most: number) => {
    const set = qos.enabled ? qos[key] : null;
    const limit = Math.min(most, QOS_MAX_MBPS);
    if (measured === null) skipped.push(`${label} was not measured, so it is not filled.`);
    else if (measured > limit) {
      skipped.push(`${label} is above the Deco's ${limit} Mbps, so it is not filled.`);
    } else if (set !== null && measured <= set * CAPPED) capped.push(label);
    else values[key] = Math.max(QOS_MIN_MBPS, Math.floor(measured * SHARE));
  };
  one("downMbps", "Download", result.downloadMbps, qos.maxDownMbps);
  one("upMbps", "Upload", result.uploadMbps, qos.maxUpMbps);
  if (capped.length) {
    skipped.push(
      `${capped.join(" and ")} may be held down by QoS, so not filled. Turn QoS off in the Deco app to measure the line.`,
    );
  }
  const read = (v: number | null) => (v === null ? "not measured" : `${Math.round(v)} Mbps`);
  const when = `${formatDate(result.finishedAt)}, ${formatClock(result.finishedAt)}`;
  const text = [
    `Measured ${read(result.downloadMbps)} down, ${read(result.uploadMbps)} up (${when}).`,
    ...skipped,
  ].join(" ");
  return { values, text };
}

// The newest complete test, if it is recent enough to stand for the line now. With QoS off, one
// close to the stored limit may date from while it was on: then a new test is run instead.
export function recentResult(results: readonly SpeedTestResult[], now: number, qos: Qos) {
  const ok = results.find((r) => r.status === "ok" && r.method > 1);
  if (!ok || now - ok.finishedAt > SPEED_TEST_RECENT_MS) return undefined;
  const near = (measured: number | null, set: number | null) =>
    measured !== null && set !== null && measured >= set * SHARE && measured <= set * CAPPED;
  const stale =
    !qos.enabled && (near(ok.downloadMbps, qos.downMbps) || near(ok.uploadMbps, qos.upMbps));
  return stale ? undefined : ok;
}

export function SpeedTestFill(p: { qos: Qos; onFill: (values: Partial<BandwidthForm>) => void }) {
  const list = useSpeedTests();
  const run = useRunSpeedTest();
  const [text, setText] = useState("");
  // The speed test is turned off on this panel.
  if (list.error && notConfigured(list.error)) return null;
  const busy = run.isPending || list.data?.running === true;
  const apply = (result: SpeedTestResult) => {
    const fill = speedFill(result, p.qos);
    p.onFill(fill.values);
    setText(result.status === "ok" ? fill.text : `${fill.text} ${result.message ?? ""}`.trim());
  };
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="secondary"
        size="pill"
        className="w-full"
        disabled={busy || list.isPending}
        onClick={() => {
          const recent = recentResult(list.data?.results ?? [], Date.now(), p.qos);
          if (recent) apply(recent);
          else {
            setText("");
            run.mutate(undefined, { onSuccess: apply });
          }
        }}
      >
        {busy ? <Spinner data-icon="inline-start" /> : null}
        {busy ? "Testing..." : "Use speed test"}
      </Button>
      <p className="text-[13px] text-ink-muted">
        Fills in 90% of a speed test run by the panel's computer, which should be on a cable. A new
        test uses up to 2 GB.
      </p>
      <p className="min-h-20 text-[13px] text-ink tabular-nums" aria-live="polite">
        {text}
      </p>
    </div>
  );
}
