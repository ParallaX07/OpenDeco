import type { JobView, WriteJobState } from "@shared/schemas/jobs";
import { CircleCheck, Loader, OctagonAlert, TriangleAlert, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";

// Same height idle or busy: the region is reserved, so nothing shifts.
export const STATUS_AREA_HEIGHT = "h-10";

type Look = { Icon: typeof Loader; cls: string; spin?: boolean };
const LOOK: Record<WriteJobState, Look> = {
  queued: { Icon: Loader, cls: "text-ink-muted", spin: true },
  snapshotting: { Icon: Loader, cls: "text-ink-muted", spin: true },
  sending: { Icon: Loader, cls: "text-brand-ink", spin: true },
  router_busy: { Icon: Loader, cls: "text-warn", spin: true },
  verifying: { Icon: Loader, cls: "text-brand-ink", spin: true },
  done: { Icon: CircleCheck, cls: "text-ok" },
  restored: { Icon: Undo2, cls: "text-warn" },
  failed: { Icon: OctagonAlert, cls: "text-danger" },
};

export function jobText(job: JobView, secondsLeft: number | null): string {
  const what = job.name;
  switch (job.state) {
    case "queued":
      return `${what}: waiting for its turn`;
    case "snapshotting":
      return `${what}: saving the current settings`;
    case "sending":
      return `${what}: sending`;
    case "router_busy":
      return secondsLeft === null
        ? `${what}: router busy`
        : `${what}: router busy, retrying in ${secondsLeft} s`;
    case "verifying":
      return `${what}: verifying`;
    case "done":
      return `${what}: done`;
    case "restored":
      return `${what}: restored the previous value`;
    case "failed":
      return `${what}: failed${job.error ? `, ${job.error}` : ""}`;
  }
}

export type WriteStatusViewProps = {
  job: JobView | null;
  // Whole seconds until the router lockout ends (router_busy only).
  secondsLeft: number | null;
  onDismiss?: () => void;
  className?: string;
};

export function WriteStatusView({ job, secondsLeft, onDismiss, className }: WriteStatusViewProps) {
  const frame = cn("flex items-center gap-2 px-3 text-sm", STATUS_AREA_HEIGHT, className);
  // Idle keeps its size but draws nothing, so the header shows no empty box.
  if (!job)
    return <div data-testid="write-status" data-idle="" className={frame} aria-live="polite" />;
  const { Icon, cls, spin } = LOOK[job.state];
  const text = jobText(job, secondsLeft);
  const sticky = job.state === "failed" || job.state === "restored";
  return (
    <div
      data-testid="write-status"
      data-state={job.state}
      className={frame}
      role="status"
      aria-live="polite"
    >
      {spin ? (
        <Spinner
          role={undefined}
          aria-label={undefined}
          aria-hidden
          className={cn("shrink-0", cls, "motion-reduce:animate-none")}
        />
      ) : (
        <Icon className={cn("size-4 shrink-0", cls)} aria-hidden />
      )}
      <span className="min-w-0 flex-1 truncate tabular-nums" title={text}>
        {text}
      </span>
      {job.state === "restored" && (
        <TriangleAlert className="size-4 shrink-0 text-warn" aria-hidden />
      )}
      {sticky && onDismiss && (
        <Button
          variant="ghost"
          size="icon-touch"
          className="shrink-0 text-ink-muted"
          onClick={onDismiss}
          aria-label="Dismiss"
        >
          <X className="size-4" aria-hidden />
        </Button>
      )}
    </div>
  );
}
