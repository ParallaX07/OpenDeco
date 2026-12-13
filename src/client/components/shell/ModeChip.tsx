import { Badge } from "@/components/ui/badge";
import { useStatus } from "@/hooks/useStatus";
import { writesLabel } from "@/lib/format";
import { cn } from "cn";

// "fake · writes off" in the header: which Deco the panel is on and which
// write areas are enabled. The write list grows per area, so the chip may
// shrink and truncate (full text in the tooltip) instead of widening the page.
export function ModeChip({ className }: { className?: string }) {
  const { data } = useStatus();
  const label = data ? `${data.decoMode} · writes ${writesLabel(data.writes)}` : undefined;
  return (
    <Badge
      variant="muted"
      data-testid="mode-chip"
      title={label}
      className={cn("h-8 min-w-24 shrink justify-start px-3 text-[13px] tabular-nums", className)}
    >
      <span className="truncate">{label ?? " "}</span>
    </Badge>
  );
}
