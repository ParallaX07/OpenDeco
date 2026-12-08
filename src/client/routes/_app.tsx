import { createFileRoute, redirect } from "@tanstack/react-router";
import { queryKeys } from "@shared/query-keys";
import { meSchema } from "@shared/schemas/auth";
import { AppFrame } from "@/components/shell/AppFrame";
import { api } from "@/lib/api";

// Everything behind the panel login. /api/auth/me decides.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.fetchQuery({
      queryKey: queryKeys.auth,
      queryFn: () => api("/api/auth/me", meSchema),
      staleTime: 30_000,
    });
    if (!me.authenticated) throw redirect({ to: "/login" });
  },
  component: AppFrame,
});
