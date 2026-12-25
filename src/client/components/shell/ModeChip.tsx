import type { Status } from "@shared/schemas/status";
import { lazy, Suspense, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { useStatus } from "@/hooks/useStatus";
import { writesLabel } from "@/lib/format";
import { preloadOnInput } from "@/lib/lazy";
import { cn } from "cn";

// Same lazy popover as the session banner, so the first load stays small.
const loadPopover = () => import("@/features/session/NoticePopover");
const DetailPopover = lazy(loadPopover);
preloadOnInput(loadPopover);

// Which Deco the panel is on and whether it can change it, in two short words
// each. The write areas are in the accessible name, the tooltip and the popover.
export function modeSummary(status: Status) {
  const live = status.decoMode === "live";
  const stopped = !!status.writesStopped;
  const readOnly = stopped || status.deco.readOnly || status.writes.length === 0;
  const why = stopped
    ? "Writes are stopped: see the session banner."
    : status.deco.readOnly
      ? "The panel is read-only: see the session banner."
      : readOnly
        ? "Changes are off."
        : `Changes are on for: ${writesLabel(status.writes)}.`;
  return {
    mode: live ? "Live" : "Demo",
    state: readOnly ? "Read-only" : "Changes on",
    detail: `${live ? "Your real Deco." : "A fake Deco, not your router."} ${why}`,
  };
}

// Fixed width, so the header never moves when the status arrives.
const SIZE = "h-11 w-20 shrink-0 sm:w-36";

export function ModeChip({ className }: { className?: string }) {
  const { data } = useStatus();
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  if (!data) return <div data-testid="mode-chip" className={cn(SIZE, className)} />;
  const { mode, state, detail } = modeSummary(data);
  const toggle = () => {
    setOpened(true);
    setOpen((o) => !o);
  };
  const trigger = (props: ComponentProps<typeof Button>) => (
    <Button
      variant="ghost"
      data-testid="mode-chip"
      aria-label={`${mode}, ${state}. ${detail}`}
      title={detail}
      {...props}
      className={cn(
        SIZE,
        "flex-col gap-0 px-1 text-xs leading-4 font-normal text-ink-muted sm:flex-row sm:gap-1 sm:text-[13px]",
        className,
      )}
    >
      <span className="font-[550] text-ink">{mode}</span>
      <span className="hidden sm:inline" aria-hidden>
        ·
      </span>
      <span>{state}</span>
    </Button>
  );
  const standIn = trigger({ "aria-haspopup": "dialog", "aria-expanded": open, onClick: toggle });
  if (!opened) return standIn;
  return (
    <Suspense fallback={standIn}>
      <DetailPopover
        open={open}
        onToggle={toggle}
        trigger={trigger({})}
        align="end"
        testId="mode-chip-detail"
      >
        <p className="text-sm break-words">{detail}</p>
      </DetailPopover>
    </Suspense>
  );
}
