"use client";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import { cn } from "cn";

import { hitArea } from "@/components/ui/hit-area";

function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      className={cn("grid w-full gap-2", className)}
      {...props}
    />
  );
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        "group/radio-group-item peer relative flex aspect-square size-5 shrink-0 rounded-full border border-ink-muted/60 outline-none transition-[background-color,border-color] duration-(--dur-in) ease-out group-has-[:focus-visible]/field-label:ring-0 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:ring-2 aria-invalid:ring-danger data-checked:border-brand data-checked:bg-brand",
        hitArea,
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator
        data-slot="radio-group-indicator"
        className="absolute inset-0 m-auto size-2 rounded-full bg-brand-fg transition-[opacity,scale] duration-(--dur-in) ease-out data-starting-style:scale-80 data-starting-style:opacity-0 data-ending-style:scale-80 data-ending-style:opacity-0 data-ending-style:duration-(--dur-out)"
      />
    </RadioPrimitive.Root>
  );
}

export { RadioGroup, RadioGroupItem };
