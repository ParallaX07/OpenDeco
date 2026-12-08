import { useStatus } from "@/hooks/useStatus";
import { writesLabel } from "@/lib/format";
import { cn } from "cn";

// "fake · writes off" in the header: which Deco the panel is on and which
// write areas are enabled.
export function ModeChip({ className }: { className?: string }) {
  const { data } = useStatus();
  return (
    <span
      data-testid="mode-chip"
      className={cn(
        "inline-flex h-8 min-w-24 shrink-0 items-center justify-center rounded-full bg-surface-2 px-3 text-[13px] text-ink-muted tabular-nums",
        className,
      )}
    >
      {data ? `${data.decoMode} · writes ${writesLabel(data.writes)}` : " "}
    </span>
  );
}
