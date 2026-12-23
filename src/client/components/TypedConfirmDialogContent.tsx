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
import { Field, FieldLabel } from "@/components/ui/field";

export type TypedConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  // What the user must type, exactly (case and spacing included).
  expected: string;
  confirmLabel: string;
  pending?: boolean;
  // Set while something in `description` must be done first (a box to tick): the word
  // cannot be typed or confirmed until it clears.
  blocked?: boolean;
  // Gets the text the user typed (the confirmation word, as the server checks it).
  onConfirm: (typed: string) => void;
};

// Destructive-style confirmation: the button stays disabled until the typed
// text equals `expected`.
export function TypedConfirmDialogContent(p: TypedConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const matches = typed === p.expected;
  // Every close and reopen starts empty. The dialog stays mounted and a caller may close it
  // itself (without onOpenChange), so watch `open` rather than the dialog's own events.
  const [wasOpen, setWasOpen] = useState(p.open);
  if (wasOpen !== p.open) {
    setWasOpen(p.open);
    setTyped("");
  }
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      {/* Long texts scroll inside the dialog, so the button stays reachable on a short screen. */}
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{p.title}</DialogTitle>
          <DialogDescription render={<div />}>{p.description}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="typed-confirm">
            Type <code className="break-all rounded bg-surface-2 px-1">{p.expected}</code> to
            confirm
          </FieldLabel>
          <Input
            id="typed-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={p.blocked}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="h-11"
          />
        </Field>
        <DialogFooter>
          <Button
            size="pill"
            className="bg-danger text-brand-fg hover:bg-danger/90"
            disabled={!matches || p.pending || p.blocked}
            onClick={() => p.onConfirm(typed)}
          >
            {p.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
