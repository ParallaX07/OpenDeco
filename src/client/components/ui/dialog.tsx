"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { useIsWide } from "@/hooks/useIsDesktop";
import { clickedElement } from "@/lib/clicked";
import { XIcon } from "lucide-react";

// On phones a small centred box. From md up a card that grows out of whatever was clicked:
// the same parts on Base UI's Popover, which can hang from an element.
const Anchored = React.createContext<{ anchored: boolean; open: boolean }>({
  anchored: false,
  open: false,
});

type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
};

function Dialog({ open, onOpenChange, children }: DialogProps) {
  const anchored = useIsWide();
  const value = React.useMemo(() => ({ anchored, open }), [anchored, open]);
  return (
    <Anchored value={value}>
      {anchored ? (
        <PopoverPrimitive.Root modal open={open} onOpenChange={onOpenChange}>
          {children}
        </PopoverPrimitive.Root>
      ) : (
        <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
          {children}
        </DialogPrimitive.Root>
      )}
    </Anchored>
  );
}

const BACKDROP =
  "fixed inset-0 isolate z-50 bg-scrim transition-opacity duration-(--dur-in) ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 data-ending-style:duration-(--dur-out)";
const POPUP =
  "z-50 grid gap-4 overflow-y-auto overscroll-contain rounded-2xl bg-raised text-sm text-ink shadow-lg ring-1 ring-line outline-none transition-[opacity,scale] duration-(--dur-in) ease-out data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 data-ending-style:duration-(--dur-out)";

type DialogContentProps = {
  className?: string;
  children: React.ReactNode;
  showCloseButton?: boolean;
};

function DialogContent({ showCloseButton = true, ...props }: DialogContentProps) {
  const { anchored } = React.useContext(Anchored);
  const Close = anchored ? PopoverPrimitive.Close : DialogPrimitive.Close;
  // Always there for screen readers and the focus trap; `showCloseButton` shows it.
  const close = (
    <Close
      data-slot="dialog-close"
      className={showCloseButton ? undefined : "sr-only"}
      render={<Button variant="ghost" className="absolute top-2 right-2" size="icon-sm" />}
    >
      <XIcon />
      <span className="sr-only">Close</span>
    </Close>
  );
  return anchored ? (
    <AnchoredContent {...props} close={close} />
  ) : (
    <DialogPrimitive.Portal data-slot="dialog-portal">
      {/* forceRender: also over a sheet or dialog that opened this one. */}
      <DialogPrimitive.Backdrop data-slot="dialog-overlay" forceRender className={BACKDROP} />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        className={cn(
          POPUP,
          "fixed top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-full max-w-[min(24rem,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 p-4",
          props.className,
        )}
      >
        {props.children}
        {close}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

function AnchoredContent({
  className,
  children,
  close,
}: Omit<DialogContentProps, "showCloseButton"> & { close: React.ReactNode }) {
  const { open } = React.useContext(Anchored);
  const popup = React.useRef<HTMLDivElement>(null);
  // Taken once per opening: it must not move to a later click while the card is up.
  const [from, setFrom] = React.useState<{ open: boolean; el: HTMLElement | null }>({
    open: false,
    el: null,
  });
  if (from.open !== open) setFrom({ open, el: open ? clickedElement() : from.el });
  const box = from.el?.getBoundingClientRect();
  // Where the page has room for the card left of the control's right edge, line those up, so
  // the card stays within the content column.
  const pageLeft = document.querySelector("main")?.getBoundingClientRect().left ?? 0;
  const align = box && box.right - pageLeft >= 400 ? "end" : "start";
  return (
    <PopoverPrimitive.Portal data-slot="dialog-portal">
      {/* Lighter than under a phone sheet: the page stays readable around a small card. */}
      <PopoverPrimitive.Backdrop
        data-slot="dialog-overlay"
        className={cn(BACKDROP, "bg-scrim/50")}
      />
      <PopoverPrimitive.Positioner
        className="isolate z-50"
        anchor={from.el}
        align={align}
        sideOffset={8}
        collisionPadding={16}
        // Always whole on the screen, even if a tall form then covers its button.
        sticky
        collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
      >
        <PopoverPrimitive.Popup
          data-slot="dialog-content"
          finalFocus={(): HTMLElement | boolean => {
            // A confirmation that took this form's place already has the focus.
            const now = document.activeElement?.closest("[data-slot=dialog-content]");
            if (now && now !== popup.current) return false;
            return from.el && !from.el.matches("h1") ? from.el : true;
          }}
          ref={popup}
          className={cn(
            POPUP,
            "relative max-h-[calc(100dvh-2rem)] w-100 origin-(--transform-origin) p-5",
            className,
          )}
        >
          {children}
          {close}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-2xl p-4", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  const { anchored } = React.useContext(Anchored);
  const Title = anchored ? PopoverPrimitive.Title : DialogPrimitive.Title;
  return (
    <Title
      data-slot="dialog-title"
      className={cn("font-heading text-[17px] leading-snug font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  const { anchored } = React.useContext(Anchored);
  const Description = anchored ? PopoverPrimitive.Description : DialogPrimitive.Description;
  return (
    <Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle };
