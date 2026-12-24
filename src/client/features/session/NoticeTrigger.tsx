import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";

// The banner's one-line text button: the popover's trigger.
export function NoticeTrigger({
  extra,
  title,
  ...props
}: ComponentProps<typeof Button> & { extra: number; title: string }) {
  return (
    <Button
      variant="ghost"
      {...props}
      title={title}
      className="min-h-11 min-w-0 flex-1 justify-start text-left font-normal"
    >
      <span className="truncate">{title}</span>
      {extra > 0 && <span className="ml-2 text-ink-muted">+{extra}</span>}
    </Button>
  );
}
