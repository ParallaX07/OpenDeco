// The dialog containers. Their chunk (Base UI dialog and sheet) loads apart from
// the screens that use them; see lib/lazy.
import { lazyDialog } from "@/lib/lazy";

export type FormDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  // A step inside the form: a Back button replaces the close button.
  onBack?: () => void;
  children: React.ReactNode;
};

export type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
};

// A form container: a bottom sheet on phones, a card at the clicked control from md up.
export const FormDialog = lazyDialog<FormDialogProps>(() =>
  import("./dialogsContent").then((m) => m.FormDialogContent),
);

// A plain yes/no confirmation (the typed word is for disruptive writes only).
export const ConfirmDialog = lazyDialog<ConfirmDialogProps>(() =>
  import("./dialogsContent").then((m) => m.ConfirmDialogContent),
);
