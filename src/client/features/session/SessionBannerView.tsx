import type { Status } from "@shared/schemas/status";
import { lazy, Suspense, useState } from "react";
import { Info, OctagonAlert, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";
import { NoticeTrigger } from "./NoticeTrigger";
import { preloadOnInput } from "@/lib/lazy";
import { buildNotices, type Notice, type NoticeAction, type NoticeSeverity } from "./notices";

// The popover (and its positioning library) loads when first opened; the same
// button stands in until then.
const loadPopover = () => import("./NoticePopover");
const NoticePopover = lazy(loadPopover);
preloadOnInput(loadPopover);

// Fixed height: nothing below it moves when the state changes.
export const BANNER_HEIGHT = "h-12";

const Dot = ({ className }: { className?: string }) => (
  <span className={cn("flex h-5 w-2 items-center justify-center", className)} aria-hidden>
    <span className="size-2 rounded-full bg-current" />
  </span>
);

const ICON: Record<NoticeSeverity, { Icon: React.ElementType; cls: string }> = {
  ok: { Icon: Dot, cls: "text-ok" },
  info: { Icon: Info, cls: "text-ink-muted" },
  warn: { Icon: TriangleAlert, cls: "text-warn" },
  danger: { Icon: OctagonAlert, cls: "text-danger" },
};

const ACTION_LABEL: Record<NoticeAction, { short: string; full: string }> = {
  release: { short: "Release", full: "Release for the app" },
  resume: { short: "Resume", full: "Resume" },
  "unlock-login": { short: "Unlock", full: "Unlock" },
  "host-key": { short: "Review", full: "Review" },
  "clear-writes": { short: "Clear", full: "Clear" },
  dismiss: { short: "Dismiss", full: "Dismiss" },
};

export type SessionBannerViewProps = {
  status: Status | undefined;
  // The status request failed (the panel server itself is unreachable).
  failed: boolean;
  // A write job is running: Release (and anything that would cut it off) is disabled.
  jobInFlight: boolean;
  expanded: boolean;
  dismissed: readonly string[];
  actionPending?: boolean;
  onToggleExpanded: () => void;
  onAction: (action: NoticeAction, noticeKey: string) => void;
};

export function SessionBannerView(p: SessionBannerViewProps) {
  // Stays mounted once opened, so closing behaves as usual.
  const [opened, setOpened] = useState(p.expanded);
  if (p.expanded && !opened) setOpened(true);
  // -mx/px keep the text on the page's column, filled or not.
  const frame = cn("relative -mx-3 flex items-center gap-2 rounded-lg px-3", BANNER_HEIGHT);

  if (!p.status) {
    return p.failed ? (
      <div data-testid="session-banner" className={cn(frame, "bg-surface-2")} role="status">
        <OctagonAlert className="size-5 shrink-0 text-danger" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm">Panel server unreachable</span>
      </div>
    ) : (
      <div data-testid="session-banner" className={frame} aria-busy="true">
        <Skeleton className="h-4 w-48 max-w-full" />
      </div>
    );
  }

  const notices = buildNotices(p.status, p.dismissed);
  const primary = notices[0];
  if (!primary) return <div data-testid="session-banner" className={frame} />;
  const { Icon, cls } = ICON[primary.severity];
  // The first notice that has an action, so Release for the app stays one tap
  // away when a read-only or stale-jobs notice (no action) is on top.
  const actionNotice = notices.find((n) => n.action);
  const extra = notices.length - 1;
  // Only something that needs attention gets a filled bar.
  const quiet = primary.severity === "ok" || primary.severity === "info";
  const actionButton = (n: Notice, compact: boolean) => {
    const a = n.action!;
    const blocked = a === "release" && p.jobInFlight;
    return (
      <Button
        variant={compact && quiet ? "ghost" : "secondary"}
        className={cn(
          "h-11 shrink-0 text-[13px]",
          compact && quiet ? "px-2 text-brand-ink" : "px-3",
          compact && !quiet && "bg-raised",
        )}
        aria-label={ACTION_LABEL[a].full}
        disabled={blocked || p.actionPending}
        title={blocked ? "A write is in flight" : undefined}
        onClick={() => p.onAction(a, n.key)}
      >
        {compact ? (
          <>
            <span className="xl:hidden">{ACTION_LABEL[a].short}</span>
            <span className="hidden xl:inline">{ACTION_LABEL[a].full}</span>
          </>
        ) : (
          ACTION_LABEL[a].full
        )}
      </Button>
    );
  };

  const trigger = (
    <NoticeTrigger
      title={primary.text}
      extra={extra}
      quiet={quiet}
      aria-haspopup="dialog"
      aria-expanded={p.expanded}
      onClick={p.onToggleExpanded}
    />
  );

  return (
    <div data-testid="session-banner" className={cn(frame, !quiet && "bg-surface-2")} role="status">
      <Icon className={cn(primary.severity !== "ok" && "size-5", "shrink-0", cls)} aria-hidden />
      {opened ? (
        <Suspense fallback={trigger}>
          <NoticePopover
            open={p.expanded}
            onToggle={p.onToggleExpanded}
            trigger={<NoticeTrigger title={primary.text} extra={extra} quiet={quiet} />}
          >
            <ul className="flex flex-col gap-3">
              {notices.map((n) => {
                const I = ICON[n.severity];
                return (
                  <li key={n.key} className="flex items-start gap-2 text-sm">
                    <I.Icon className={cn("mt-0.5 size-4 shrink-0", I.cls)} aria-hidden />
                    <span className="min-w-0 break-words">
                      {n.text}
                      {n.detail && (
                        <span className="block text-[13px] text-ink-muted">{n.detail}</span>
                      )}
                    </span>
                    {n.action && n !== actionNotice ? (
                      <span className="ml-auto">{actionButton(n, false)}</span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </NoticePopover>
        </Suspense>
      ) : (
        trigger
      )}
      {actionNotice && actionButton(actionNotice, true)}
    </div>
  );
}
