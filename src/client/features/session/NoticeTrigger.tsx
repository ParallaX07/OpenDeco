import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

// The banner's text button: the popover's trigger. Two lines at most, inside the
// banner's fixed height.
export function NoticeTrigger({
  extra,
  title,
  quiet,
  ...props
}: ComponentProps<typeof Button> & { extra: number; title: string; quiet?: boolean }) {
  return (
    <Button
      variant="ghost"
      {...props}
      title={title}
      className={cn(
        "h-11 min-w-0 flex-1 justify-start px-0 text-left text-[13px] leading-4 whitespace-normal hover:bg-transparent",
        quiet ? "font-normal text-ink-muted" : "font-medium text-ink",
      )}
    >
      <span className="line-clamp-2 min-w-0 break-words">{title}</span>
      {extra > 0 && <span className="ml-1 shrink-0 text-ink-muted">+{extra}</span>}
    </Button>
  );
}
