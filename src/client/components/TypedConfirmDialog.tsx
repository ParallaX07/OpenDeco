import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type TypedConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  // What the user must type, exactly (case and spacing included).
  expected: string;
  confirmLabel: string;
  pending?: boolean;
  // Gets the text the user typed (the confirmation word, as the server checks it).
  onConfirm: (typed: string) => void;
};

// Destructive-style confirmation: the button stays disabled until the typed
// text equals `expected`.
export function TypedConfirmDialog(p: TypedConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const matches = typed === p.expected;
  return (
    <Dialog
      open={p.open}
      onOpenChange={(open) => {
        if (!open) setTyped("");
        p.onOpenChange(open);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription render={<div />}>{p.description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="typed-confirm">
            Type <code className="break-all rounded bg-surface-2 px-1">{p.expected}</code> to
            confirm
          </Label>
          <Input
            id="typed-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="h-11"
          />
        </div>
        <DialogFooter>
          <Button
            className="h-11 rounded-full bg-danger px-5 text-brand-fg hover:bg-danger/90"
            disabled={!matches || p.pending}
            onClick={() => p.onConfirm(typed)}
          >
            {p.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
