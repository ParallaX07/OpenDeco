import {
  KEPT_CHANNELS,
  keptChannels,
  OPTIMIZE_WORD,
  type BandChannel,
  type OptimizationView,
} from "@shared/schemas/optimization";
import type { WifiBand } from "@shared/schemas/wifi";
import { Info, Radar } from "lucide-react";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { WritesOffNote } from "@/components/WritesOffNote";
import { Card, InfoRow, SectionLabel } from "@/features/ipv6/rows";
import { useJobActive } from "@/features/wifi/useWifi";
import { useWritesOn } from "@/hooks/useWritesOn";
import { useOptimization, useOptimize, useScan } from "./useOptimization";

const BAND_NAME: Record<WifiBand, string> = { band2_4: "2.4 GHz", band5_1: "5 GHz" };

const channel = (b: BandChannel | undefined) =>
  b?.channel == null ? "unknown" : `Channel ${b.channel}`;

// One band: off when its switch is off, never "perfect" for a band that is not on.
function bandValue(band: BandChannel, scanning: boolean): string {
  if (band.enabled === false) return "Off";
  if (scanning) return "Detecting...";
  return channel(band);
}

function headline(view: OptimizationView, scanning: boolean): { title: string; text: string } {
  if (scanning) return { title: "Scanning...", text: "Wi-Fi Interference: detecting." };
  if (view.scan?.fresh) {
    return view.scan.needOptimize
      ? {
          title: "Interference found",
          text: "Some frequency bands have interference: optimize them now.",
        }
      : { title: "No optimization needed", text: "The last scan found nothing to optimize." };
  }
  return {
    title: "Wi-Fi Interference",
    text: "Scan for interference on your Wi-Fi channels, then optimize them if needed.",
  };
}

function Body({ view }: { view: OptimizationView }) {
  const scan = useScan();
  const optimize = useOptimize();
  const [asking, setAsking] = useState(false);
  const areaOn = useWritesOn("optimization");
  const jobActive = useJobActive();
  const scanning = scan.isPending || view.scanning;
  const head = headline(view, scanning);
  const found = !!view.scan?.fresh && view.scan.needOptimize;
  const after = view.result?.after;
  return (
    <>
      <WritesOffNote area="optimization" show={!areaOn && view.scannable.ok} />
      {!view.scannable.ok && (
        <Alert className="rounded-xl border-0 bg-surface-2" data-testid="unwritable">
          <Info aria-hidden />
          <AlertDescription>
            {view.scannable.reason}. This screen is read-only: the panel does not scan or optimize
            until both have been verified on this Deco.
          </AlertDescription>
        </Alert>
      )}
      <section className="flex flex-col items-center gap-2 rounded-2xl bg-linear-to-br from-hero-from to-hero-to p-6 text-center text-hero-fg">
        {scanning ? (
          <Spinner className="size-12" />
        ) : (
          <Radar className="size-12" strokeWidth={1.5} aria-hidden />
        )}
        <h2 className="text-lg font-semibold">{head.title}</h2>
        {/* Two lines reserved: the text changes with the state, the height does not. */}
        <p className="min-h-10 text-sm" aria-live="polite">
          {head.text}
        </p>
      </section>
      <Card>
        {view.bands.map((b) => (
          <InfoRow
            key={b.band}
            label={`${BAND_NAME[b.band]} Wi-Fi`}
            value={bandValue(b, scanning)}
          />
        ))}
      </Card>
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          size="pill"
          variant={found ? "outline" : "default"}
          className="w-full"
          disabled={!view.scannable.ok || !areaOn || scanning || jobActive}
          onClick={() => scan.mutate()}
        >
          {scanning ? "Scanning..." : "Scan"}
        </Button>
        <Button
          type="button"
          size="pill"
          variant={found ? "default" : "outline"}
          className="w-full"
          disabled={
            !found || !view.writable.ok || !areaOn || scanning || jobActive || optimize.isPending
          }
          onClick={() => setAsking(true)}
        >
          Optimize
        </Button>
      </div>
      {view.result && after && (
        <section>
          <SectionLabel>Last optimization</SectionLabel>
          {keptChannels(view.result.before, after) && (
            <p className="px-1 pb-2 text-sm text-ink-muted">{KEPT_CHANNELS}.</p>
          )}
          {view.result.changed.length > 0 && (
            <p className="px-1 pb-2 text-sm break-words text-ink-muted">
              Other Wi-Fi fields changed: {view.result.changed.join(", ")}.
            </p>
          )}
          <Card>
            {view.result.before.map((b) => {
              const now = after.find((a) => a.band === b.band);
              return (
                <InfoRow
                  key={b.band}
                  label={`${BAND_NAME[b.band]} Wi-Fi`}
                  value={
                    now?.enabled === false
                      ? "Off"
                      : now?.channel === b.channel
                        ? `${channel(now)}, unchanged`
                        : `${channel(b)} → ${channel(now)}`
                  }
                />
              );
            })}
          </Card>
        </section>
      )}
      <TypedConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Optimize"
        description={
          <p>
            The network may be unstable during optimization: Wi-Fi drops for a minute or more and
            channels change. This cannot be undone. Keep the Deco app ready on a phone.
          </p>
        }
        expected={OPTIMIZE_WORD}
        confirmLabel="Optimize"
        pending={optimize.isPending}
        onConfirm={(word) => {
          setAsking(false);
          optimize.mutate(word);
        }}
      />
    </>
  );
}

// More -> Network Optimization: Scan, the result per band, Optimize, channels before and after.
export function OptimizationScreen() {
  const q = useOptimization();
  const d = q.data;
  return (
    <div className="max-w-160">
      <SubPageBar title="Network Optimization" />
      <Freshness readAt={d?.readAt} stale={d?.stale || (!!q.error && !d)} />
      <div className="flex flex-col gap-3">
        {q.isPending ? (
          <Skeleton className="h-96 w-full rounded-2xl" />
        ) : d ? (
          <Body view={d} />
        ) : (
          <Unavailable error={q.error} />
        )}
      </div>
    </div>
  );
}
