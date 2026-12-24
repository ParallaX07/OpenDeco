import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { cn } from "cn";
import { CheckIcon } from "lucide-react";

import { hitArea } from "@/components/ui/hit-area";

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer relative flex size-5 shrink-0 items-center justify-center rounded-sm border border-ink-muted/60 outline-none transition-[background-color,border-color] duration-(--dur-in) ease-out group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-2 aria-invalid:ring-danger data-checked:border-brand data-checked:bg-brand data-checked:text-brand-fg",
        hitArea,
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-[opacity,scale] duration-(--dur-in) ease-out data-starting-style:scale-80 data-starting-style:opacity-0 data-ending-style:scale-80 data-ending-style:opacity-0 data-ending-style:duration-(--dur-out) [&>svg]:size-3.5"
      >
        <CheckIcon />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
