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
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<Values>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { password: "" },
  });
  const login = useMutation({
    mutationFn: (body: Values) => api("/api/auth/login", meSchema, { method: "POST", body }),
    onSuccess: async (me) => {
      qc.setQueryData(queryKeys.auth, me);
      await navigate({ to: "/", replace: true });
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
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-6 py-8">
      <div>
        <h1 className="text-[26px] leading-8 font-[550] tracking-[-0.025em]">Deco Panel</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Unofficial local control panel. Sign in to continue.
        </p>
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={handleSubmit((v) => login.mutate(v), toastFirstFieldError)}
      >
        <Field>
          <FieldLabel htmlFor="panel-password" className="text-[13px] font-[550] text-ink-muted">
            Panel password
          </FieldLabel>
          <Input
            id="panel-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            aria-invalid={!!errors.password || login.isError}
            {...register("password")}
          />
        </Field>
        <Button type="submit" disabled={login.isPending} size="pill" className="w-full">
          Sign in
        </Button>
      </form>
    </main>
  );
}
