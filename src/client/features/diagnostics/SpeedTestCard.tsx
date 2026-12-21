import type { SpeedTestResult } from "@shared/schemas/diagnostics";
import { Gauge } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import { formatDateTime } from "./DiagnosticsScreen";
import { formatMbps, formatMs } from "./speedOnuFormat";
import { notConfigured, useRunSpeedTest, useSpeedTests } from "./useSpeedOnu";

const RECENT = 5;

const STATUS_NOTE: Record<SpeedTestResult["status"], string> = {
  ok: "",
  partial: "Ended early",
  rate_limited: "Rate limited by Cloudflare",
  failed: "Failed",
};

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[12px] text-ink-muted">{label}</p>
      <p className="text-[17px] font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export function SpeedTestCard() {
  const list = useSpeedTests();
  const run = useRunSpeedTest();
  if (list.error && notConfigured(list.error)) return null;
  const results = list.data?.results ?? [];
  const latest = run.data ?? results[0] ?? null;
  const busy = run.isPending || list.data?.running === true;
  return (
    <section
      aria-label="Speed Test"
      className="flex flex-col gap-3 rounded-2xl bg-surface px-4 py-4"
      data-testid="speedtest-card"
    >
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <Gauge className="size-5 text-ink-muted" aria-hidden />
        Speed Test
      </h2>
      <p className="text-sm text-ink-muted">
        Uses Cloudflare (speed.cloudflare.com); moves up to ~150 MB and takes up to a minute; not
        TP-Link&apos;s test.
      </p>
      <div className="flex items-center gap-3">
        <Button size="lg" className="min-w-44" disabled={busy} onClick={() => run.mutate()}>
          {busy ? <Spinner data-icon="inline-start" /> : null}
          {busy ? "Testing..." : "Run Speed Test"}
        </Button>
        <p className="h-5 min-w-0 text-[13px] text-ink-muted" aria-live="polite">
          {latest ? `Last run ${formatDateTime(latest.finishedAt)}` : ""}
        </p>
      </div>
      {list.isPending ? (
        <Skeleton className="h-14 w-full rounded-xl" />
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="speedtest-latest">
          <Stat label="Download" value={formatMbps(latest?.downloadMbps ?? null)} />
          <Stat label="Upload" value={formatMbps(latest?.uploadMbps ?? null)} />
          <Stat label="Latency" value={formatMs(latest?.latencyMs ?? null)} />
          <Stat label="Jitter" value={formatMs(latest?.jitterMs ?? null)} />
        </div>
      )}
      {latest && STATUS_NOTE[latest.status] ? (
        <p className="text-[13px] text-warn">
          {STATUS_NOTE[latest.status]}
          {latest.message ? `: ${latest.message}` : ""}
        </p>
      ) : null}
      {results.length > 1 ? (
        <div>
          <h3 className="pb-1 text-[13px] font-semibold text-ink-muted">Recent results</h3>
          <ul
            className="divide-y divide-line text-[13px] tabular-nums"
            data-testid="speedtest-list"
          >
            {results.slice(0, RECENT).map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                <span className="text-ink-muted">{formatDateTime(r.finishedAt)}</span>
                <span className={cn(r.status === "failed" && "text-danger")}>
                  {r.status === "failed"
                    ? "Failed"
                    : `${formatMbps(r.downloadMbps)} down · ${formatMbps(r.uploadMbps)} up · ${formatMs(r.latencyMs)}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
