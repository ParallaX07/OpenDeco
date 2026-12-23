import { cn } from "cn";

// The footer of a form inside a dialog or sheet: shadcn's DialogFooter classes,
// without pulling the dialog into the screen's first download. Keep them equal.
export function FormFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}
