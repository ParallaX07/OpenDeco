import { Badge } from "@/components/ui/badge";
import { useStatus } from "@/hooks/useStatus";
import { writesLabel } from "@/lib/format";
import { cn } from "cn";

// "fake · writes off" in the header: which Deco the panel is on and which
// write areas are enabled.
export function ModeChip({ className }: { className?: string }) {
  const { data } = useStatus();
  return (
    <Badge
      variant="muted"
      data-testid="mode-chip"
      className={cn("h-8 min-w-24 px-3 text-[13px] tabular-nums", className)}
    >
      {data ? `${data.decoMode} · writes ${writesLabel(data.writes)}` : " "}
    </Badge>
  );
}
