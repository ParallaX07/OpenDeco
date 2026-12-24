import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

import { hitArea } from "@/components/ui/hit-area";

// --off and --on are the thumb's resting positions; while pressed it stretches 12% along its
// travel, staying anchored to the side it rests on.
function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default" | "lg";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent outline-none transition-[background-color,border-color,opacity] duration-(--dur-move) ease-in-out",
        "data-[size=default]:h-[18.4px] data-[size=default]:w-[32px] data-[size=default]:[--thumb:1rem] data-[size=default]:[--off:0px] data-[size=default]:[--on:14px]",
        "data-[size=lg]:h-6 data-[size=lg]:w-11 data-[size=lg]:[--thumb:1.25rem] data-[size=lg]:[--off:1px] data-[size=lg]:[--on:21px]",
        "data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] data-[size=sm]:[--thumb:0.75rem] data-[size=sm]:[--off:0px] data-[size=sm]:[--on:10px]",
        "group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:ring-2 aria-invalid:ring-danger",
        // A visible off track in both themes; a disabled-on switch goes grey so it reads as disabled.
        "data-checked:bg-brand data-unchecked:bg-ink-muted/40 data-disabled:cursor-not-allowed data-disabled:opacity-50 data-disabled:data-checked:bg-ink-muted",
        hitArea,
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block h-(--thumb) w-(--thumb) translate-x-(--off) rounded-full bg-app shadow-sm transition-[translate,width] duration-(--dur-move) ease-in-out data-checked:translate-x-(--on) group-[:active:not([data-disabled])]/switch:w-[calc(var(--thumb)*1.12)] group-[:active:not([data-disabled])]/switch:data-checked:translate-x-[calc(var(--on)-var(--thumb)*0.12)] dark:data-checked:bg-brand-fg dark:data-unchecked:bg-ink"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
