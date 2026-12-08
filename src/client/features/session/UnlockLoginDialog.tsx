import { zodResolver } from "@hookform/resolvers/zod";
import { unlockLoginRequestSchema } from "@shared/schemas/status";
import { Controller, useForm } from "react-hook-form";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toastFirstFieldError } from "@/lib/forms";

type Values = z.input<typeof unlockLoginRequestSchema>;

export type UnlockLoginDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending?: boolean;
  // Why the panel locked logins, from the status.
  lockReason?: string | null;
  onSubmit: (values: z.infer<typeof unlockLoginRequestSchema>) => void;
};

// The Deco login lock: only the user can clear it, after logging in to the
// Deco app with the password the panel uses. Nothing here talks to the Deco.
export function UnlockLoginDialog({
  open,
  onOpenChange,
  pending,
  lockReason,
  onSubmit,
}: UnlockLoginDialogProps) {
  const { register, control, handleSubmit, watch, reset } = useForm<Values>({
    resolver: zodResolver(unlockLoginRequestSchema),
    defaultValues: { password: "" },
  });
  const confirmed = watch("confirmedInApp") === true;
  const filled = (watch("password") ?? "") !== "";
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={handleSubmit((v) => onSubmit(v), toastFirstFieldError)}
        >
          <DialogHeader>
            <DialogTitle>Unlock the Deco login</DialogTitle>
            <DialogDescription>
              The panel stopped after one failed login so it doesn't add to the account's failed
              attempts. Log in to the Deco app with the same password first, then enter it here.
              This only compares it with the password the panel has; it does not log in.
            </DialogDescription>
            {lockReason ? (
              <p className="text-[13px] text-ink-muted" data-testid="lock-reason">
                Reason: {lockReason}
              </p>
            ) : null}
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="unlock-password">TP-Link ID password</FieldLabel>
            <Input
              id="unlock-password"
              type="password"
              autoComplete="off"
              className="h-11"
              {...register("password")}
            />
          </Field>
          <Controller
            control={control}
            name="confirmedInApp"
            render={({ field }) => (
              <Field orientation="horizontal">
                <Checkbox
                  id="unlock-confirmed"
                  checked={field.value === true}
                  onCheckedChange={(c) => field.onChange(c === true ? true : undefined)}
                />
                <FieldLabel htmlFor="unlock-confirmed" className="min-h-11 items-center">
                  I just logged in to the Deco app with this password
                </FieldLabel>
              </Field>
            )}
          />
          <FieldDescription>
            You can try again at the time shown if it is too soon.
          </FieldDescription>
          <DialogFooter>
            <Button
              type="submit"
              className="h-11 rounded-full bg-brand px-5 text-brand-fg"
              disabled={!confirmed || !filled || pending}
            >
              Unlock
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
