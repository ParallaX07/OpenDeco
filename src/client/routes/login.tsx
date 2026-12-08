import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { queryKeys } from "@shared/query-keys";
import { loginRequestSchema, meSchema } from "@shared/schemas/auth";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import { toastFirstFieldError } from "@/lib/forms";
import { formatClock } from "@/lib/format";

export const Route = createFileRoute("/login")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.fetchQuery({
      queryKey: queryKeys.auth,
      queryFn: () => api("/api/auth/me", meSchema),
      staleTime: 0,
    });
    if (me.authenticated) throw redirect({ to: "/" });
  },
  component: Login,
});

type Values = z.infer<typeof loginRequestSchema>;

function Login() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { register, handleSubmit } = useForm<Values>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { password: "" },
  });
  const login = useMutation({
    mutationFn: (body: Values) => api("/api/auth/login", meSchema, { method: "POST", body }),
    onSuccess: async (me) => {
      qc.setQueryData(queryKeys.auth, me);
      await navigate({ to: "/" });
    },
    // Toasts here (not the global handler) so a 429 can say when to retry.
    onError: (err) => {
      if (err instanceof ApiError && err.status === 429 && err.retryAt) {
        toast.error(`Too many wrong passwords. Try again at ${formatClock(err.retryAt)}.`);
      } else {
        toast.error(err instanceof Error ? err.message : "Sign in failed");
      }
    },
    meta: { handled: true },
  });

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-4 py-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Deco Panel</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Unofficial local control panel. Sign in to continue.
        </p>
      </div>
      <form
        className="flex flex-col gap-4 rounded-2xl bg-surface p-4"
        onSubmit={handleSubmit((v) => login.mutate(v), toastFirstFieldError)}
      >
        <Field>
          <FieldLabel htmlFor="panel-password">Panel password</FieldLabel>
          <Input
            id="panel-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            className="h-11"
            {...register("password")}
          />
        </Field>
        <Button
          type="submit"
          disabled={login.isPending}
          className="h-11 w-full rounded-full bg-brand text-base text-brand-fg"
        >
          Sign in
        </Button>
      </form>
    </main>
  );
}
