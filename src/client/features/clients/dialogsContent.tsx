import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import type { ConfirmDialogProps, FormDialogProps } from "./dialogs";

// A form container: a bottom/side sheet on phones, a dialog from lg up.
export function FormDialogContent(p: FormDialogProps) {
  const desktop = useIsDesktop();
  const back = p.onBack && (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="-my-2 -ml-2"
      aria-label="Back"
      autoFocus
      onClick={p.onBack}
    >
      <ChevronLeft className="size-5" />
    </Button>
  );
  return desktop ? (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent showCloseButton={!back}>
        <DialogHeader>
          <div className="flex items-center gap-1">
            {back}
            <DialogTitle>{p.title}</DialogTitle>
          </div>
          {p.description ? <DialogDescription>{p.description}</DialogDescription> : null}
        </DialogHeader>
        {p.children}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent showCloseButton={!back}>
        <div className="flex items-center gap-1">
          {back}
          <SheetTitle>{p.title}</SheetTitle>
        </div>
        {p.description ? (
          <SheetDescription className="text-[13px] text-ink-muted">
            {p.description}
          </SheetDescription>
        ) : null}
        {p.children}
      </SheetContent>
    </Sheet>
  );
}

// A plain yes/no confirmation (the typed word is for disruptive writes only).
export function ConfirmDialogContent(p: ConfirmDialogProps) {
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription render={<div />}>{p.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" size="pill" onClick={() => p.onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            size="pill"
            className={p.danger ? "bg-danger text-brand-fg hover:bg-danger/90" : undefined}
            disabled={p.pending}
            onClick={p.onConfirm}
          >
            {p.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
