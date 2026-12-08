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

// A form container: a bottom/side sheet on phones, a dialog from lg up.
export function FormDialog(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const desktop = useIsDesktop();
  return desktop ? (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          {p.description ? <DialogDescription>{p.description}</DialogDescription> : null}
        </DialogHeader>
        {p.children}
      </DialogContent>
    </Dialog>
  ) : (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent>
        <SheetTitle>{p.title}</SheetTitle>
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
export function ConfirmDialog(p: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
}) {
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
