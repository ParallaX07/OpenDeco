import * as React from "react";
import { cn } from "cn";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-20 w-full rounded-lg border-0 bg-surface-2 px-3.5 py-3 text-base transition-[background-color,box-shadow,opacity] duration-(--dur-press) ease-out outline-none placeholder:text-ink-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-2 aria-invalid:ring-danger",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
