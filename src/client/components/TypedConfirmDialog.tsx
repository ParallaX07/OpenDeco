import { lazyDialog } from "@/lib/lazy";
import type { TypedConfirmDialogProps } from "./TypedConfirmDialogContent";

export type { TypedConfirmDialogProps };

// The typed-word confirmation, loaded apart from the screens that use it.
export const TypedConfirmDialog = lazyDialog<TypedConfirmDialogProps>(() =>
  import("./TypedConfirmDialogContent").then((m) => m.TypedConfirmDialogContent),
);
