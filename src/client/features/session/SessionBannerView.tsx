import type { Status } from "@shared/schemas/status";
import { lazy, Suspense, useState } from "react";
import { CircleCheck, Info, OctagonAlert, TriangleAlert } from "lucide-react";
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

// One line, fixed height: nothing below it moves when the state changes.
export const BANNER_HEIGHT = "h-12";

const ICON: Record<NoticeSeverity, { Icon: typeof Info; cls: string }> = {
  ok: { Icon: CircleCheck, cls: "text-ok" },
  info: { Icon: Info, cls: "text-brand-ink" },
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
  const frame = cn("relative flex items-center gap-2 rounded-xl bg-surface px-3", BANNER_HEIGHT);

  if (!p.status) {
    return p.failed ? (
      <div data-testid="session-banner" className={frame} role="status">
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
  const actionButton = (n: Notice, compact: boolean) => {
    const a = n.action!;
    const blocked = a === "release" && p.jobInFlight;
    return (
      <Button
        variant="secondary"
        className={cn("shrink-0 rounded-full text-sm", compact ? "h-11 px-4" : "h-9 px-3")}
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

  return (
    <div data-testid="session-banner" className={frame} role="status">
      <Icon className={cn("size-5 shrink-0", cls)} aria-hidden />
      {opened ? (
        <Suspense
          fallback={
            <NoticeTrigger
              title={primary.text}
              extra={extra}
              aria-haspopup="dialog"
              aria-expanded={p.expanded}
              onClick={p.onToggleExpanded}
            />
          }
        >
          <NoticePopover
            open={p.expanded}
            onToggle={p.onToggleExpanded}
            title={primary.text}
            extra={extra}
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
        <NoticeTrigger
          title={primary.text}
          extra={extra}
          aria-haspopup="dialog"
          aria-expanded={p.expanded}
          onClick={p.onToggleExpanded}
        />
      )}
      {actionNotice && actionButton(actionNotice, true)}
    </div>
  );
}
