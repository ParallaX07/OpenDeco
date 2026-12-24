"use client";

import { Drawer as SheetPrimitive } from "@base-ui/react/drawer";
import { cn } from "cn";
import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

function Sheet({ ...props }: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetClose({ ...props }: SheetPrimitive.Close.Props) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

// A bottom sheet: phones open detail views in it. Swipe it down to dismiss (Base UI Drawer).
function SheetContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: SheetPrimitive.Popup.Props & { showCloseButton?: boolean }) {
  return (
    <SheetPrimitive.Portal data-slot="sheet-portal">
      <SheetPrimitive.Backdrop
        data-slot="sheet-overlay"
        // Also over a sheet that opened this one, or two white sheets read as one.
        forceRender
        className="fixed inset-0 z-50 bg-scrim opacity-[calc(1-var(--drawer-swipe-progress,0))] transition-opacity duration-(--dur-sheet-in) ease-out data-swiping:duration-0 data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-[calc(var(--drawer-swipe-strength,1)*var(--dur-sheet-out))]"
      />
      <SheetPrimitive.Viewport
        data-slot="sheet-viewport"
        className="fixed inset-0 z-50 flex items-end justify-center"
      >
        <SheetPrimitive.Popup
          data-slot="sheet-content"
          // The shadow below the box is its own colour: it fills the gap when pulled past the top.
          className={cn(
            "relative flex max-h-[90dvh] w-full flex-col gap-4 overflow-y-auto overscroll-contain rounded-t-2xl bg-raised p-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] text-sm text-ink shadow-[0_3rem_0_0_var(--raised)] outline-none",
            "transform-[translateY(var(--drawer-swipe-movement-y,0px))] transition-transform duration-(--dur-sheet-in) ease-out data-swiping:duration-0 data-swiping:select-none data-starting-style:transform-[translateY(100%)] data-ending-style:transform-[translateY(100%)] data-ending-style:duration-[calc(var(--drawer-swipe-strength,1)*var(--dur-sheet-out))]",
            className,
          )}
          {...props}
        >
          <div aria-hidden className="mx-auto h-1 w-9 shrink-0 rounded-full bg-line" />
          {/* "contents": no box of its own, but a mouse drag on the text selects, not swipes. */}
          <SheetPrimitive.Content className="contents">{children}</SheetPrimitive.Content>
          {showCloseButton && (
            <SheetPrimitive.Close
              data-slot="sheet-close"
              render={<Button variant="ghost" className="absolute top-6 right-3" size="icon" />}
            >
              <XIcon />
              <span className="sr-only">Close</span>
            </SheetPrimitive.Close>
          )}
        </SheetPrimitive.Popup>
      </SheetPrimitive.Viewport>
    </SheetPrimitive.Portal>
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn("text-[17px] font-semibold", className)}
      {...props}
    />
  );
}

function SheetDescription({ className, ...props }: SheetPrimitive.Description.Props) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-ink-muted", className)}
      {...props}
    />
  );
}

export { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle };
