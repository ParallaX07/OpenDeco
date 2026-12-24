import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type UnsavedDialogProps = { open: boolean; onStay: () => void; onLeave: () => void };

export function UnsavedDialog(p: UnsavedDialogProps) {
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onStay()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Leave without saving?</DialogTitle>
          <DialogDescription className="sr-only">
            Your changes on this screen have not been saved.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="secondary" size="pill" onClick={p.onStay}>
            Keep editing
          </Button>
          <Button type="button" size="pill" variant="destructive" onClick={p.onLeave}>
            Discard changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
