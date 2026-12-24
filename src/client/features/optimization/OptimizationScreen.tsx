import {
  KEPT_CHANNELS,
  keptChannels,
  OPTIMIZE_WORD,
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
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { bandValue, resultValue } from "./format";
import { useOptimization, useOptimize, useScan } from "./useOptimization";

const BAND_NAME: Record<WifiBand, string> = { band2_4: "2.4 GHz", band5_1: "5 GHz" };

function headline(view: OptimizationView, scanning: boolean): string {
  if (scanning) return "Scanning...";
  if (view.scan?.fresh) {
    return view.scan.needOptimize ? "Interference found" : "No optimization needed";
  }
  return "Wi-Fi Interference";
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
        <Alert data-testid="unwritable">
          <Info aria-hidden />
          <AlertDescription>{view.scannable.reason}.</AlertDescription>
        </Alert>
      )}
      {/* One row whatever the state, so a scan never moves the page. */}
      <section className="flex min-h-14 items-center gap-3">
        {scanning ? (
          <Spinner className="size-6 text-ink-muted" />
        ) : (
          <Radar className={cn("size-6", found ? "text-warn" : "text-ink-muted")} aria-hidden />
        )}
        <h2 className="text-[22px] leading-7 font-[550] tracking-[-0.02em]" aria-live="polite">
          {head}
        </h2>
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
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          size="pill"
          variant={found ? "secondary" : "default"}
          className="w-full sm:w-48"
          disabled={!view.scannable.ok || !areaOn || scanning || jobActive}
          onClick={() => scan.mutate()}
        >
          {scanning ? "Scanning..." : "Scan"}
        </Button>
        <Button
          type="button"
          size="pill"
          variant={found ? "default" : "secondary"}
          className="w-full sm:w-48"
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
            <p className="pb-2 text-[13px] text-ink-muted">{KEPT_CHANNELS}.</p>
          )}
          {view.result.changed.length > 0 && (
            <p className="pb-2 text-[13px] break-words text-ink-muted">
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
                  value={resultValue(b, now)}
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
            channels change. This cannot be undone. The panel host should be on Ethernet. Keep the
            Deco app ready on a phone.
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
  const entrance = useEntrance(d !== undefined);
  return (
    <div>
      <SubPageBar title="Network Optimization" />
      <Freshness
        readAt={d?.readAt}
        stale={d?.stale || q.isError}
        refreshing={d?.refreshing && !q.isError}
      />
      <div className={cn("flex flex-col gap-3", entrance)}>
        {q.isPending ? (
          <>
            <Skeleton className="h-14" />
            <Skeleton className="h-28" />
            <Skeleton className="h-12" />
          </>
        ) : d ? (
          <Body view={d} />
        ) : (
          <Unavailable error={q.error} />
        )}
      </div>
    </div>
  );
}
