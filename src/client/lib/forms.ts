import type { FieldErrors, FieldValues } from "react-hook-form";
import { toast } from "sonner";

// Pass as the second argument of handleSubmit: validation errors become one toast.
export function toastFirstFieldError<T extends FieldValues>(errors: FieldErrors<T>): void {
  const first = Object.values(errors).find(
    (e): e is { message: string } =>
      typeof (e as { message?: unknown } | undefined)?.message === "string",
  );
  toast.error(first?.message || "Check the form");
}
