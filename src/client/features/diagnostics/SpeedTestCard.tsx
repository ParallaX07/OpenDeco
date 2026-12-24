import type { SpeedTestResult } from "@shared/schemas/diagnostics";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import { formatClock } from "@/lib/format";
import { useEntrance } from "@/lib/useEntrance";
import { groupClass, SectionLabel } from "../ipv6/rows";
import { formatDateTime } from "./DiagnosticsScreen";
import { formatMbps, formatMs } from "./speedFormat";
import { notConfigured, useRunSpeedTest, useSpeedTests } from "./useSpeed";

const RECENT = 5;

const STATUS_NOTE: Record<SpeedTestResult["status"], string> = {
  ok: "",
  partial: "Ended early",
  rate_limited: "Rate limited",
  failed: "Failed",
};

// "914 Mbps" as a large number with its unit beside it.
function Stat({ label, value, big }: { label: string; value: string; big?: boolean }) {
  const [number, unit] = value.split(" ");
  return (
    <div className="min-w-0">
      <p className="text-[13px] text-ink-muted">{label}</p>
      <p className="truncate tabular-nums">
        <span
          className={
            big
              ? "text-[44px] leading-[52px] font-[350] tracking-[-0.045em]"
              : "text-[22px] leading-8 font-[350] tracking-[-0.02em]"
          }
        >
          {number}
        </span>{" "}
        <span className={cn("text-ink-muted", big ? "text-base" : "text-[13px]")}>{unit}</span>
      </p>
    </div>
  );
}

export function SpeedTestCard() {
  const list = useSpeedTests();
  const run = useRunSpeedTest();
  const next = list.data?.nextAllowedAt ?? null;
  const waiting = next !== null && next > Date.now();
  const { refetch } = list;
  const entrance = useEntrance(list.data !== undefined);
  // Ask again when the wait is over, so the button comes back by itself.
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => void refetch(), Math.max(1_000, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, refetch]);
  if (list.error && notConfigured(list.error)) return null;
  const results = list.data?.results ?? [];
  // Old-method numbers are never shown as the current result.
  const latest = run.data ?? results.find((r) => r.method > 1) ?? null;
  const busy = run.isPending || list.data?.running === true;
  return (
    <section aria-label="Speed Test" className="flex flex-col gap-3" data-testid="speedtest-card">
      <SectionLabel>Speed Test</SectionLabel>
      {list.isPending ? (
        <Skeleton className="h-32 w-full" />
      ) : (
        <div className="grid grid-cols-2 gap-x-4 gap-y-2" data-testid="speedtest-latest">
          <Stat big label="Download" value={formatMbps(latest?.downloadMbps ?? null)} />
          <Stat big label="Upload" value={formatMbps(latest?.uploadMbps ?? null)} />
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
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
        <Button
          size="pill"
          variant="secondary"
          className="sm:min-w-48"
          disabled={busy || waiting}
          onClick={() => run.mutate()}
        >
          {busy ? <Spinner data-icon="inline-start" /> : null}
          {busy ? "Testing..." : waiting ? `Ready at ${formatClock(next)}` : "Run Speed Test"}
        </Button>
        <p className="min-w-0 text-center text-[13px] text-ink-muted" aria-live="polite">
          Uses up to 2 GB via Cloudflare.
          {latest ? ` Last run ${formatDateTime(latest.finishedAt)}` : ""}
        </p>
      </div>
      {results.length > (latest ? 1 : 0) ? (
        <div>
          <SectionLabel>Recent results</SectionLabel>
          <ul className={cn(groupClass, "tabular-nums", entrance)} data-testid="speedtest-list">
            {results.slice(0, RECENT).map((r) => (
              <li key={r.id} className="flex min-h-14 flex-col justify-center px-4 py-2">
                <span className={cn("text-[15px]", r.status === "failed" && "text-danger")}>
                  {r.status === "failed"
                    ? "Failed"
                    : `${formatMbps(r.downloadMbps)} down · ${formatMbps(r.uploadMbps)} up`}
                </span>
                <span className="text-[13px] text-ink-muted">
                  {formatDateTime(r.finishedAt)}
                  {r.status === "failed" ? "" : ` · ${formatMs(r.latencyMs)}`}
                  {r.method === 1 ? " (old method)" : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
