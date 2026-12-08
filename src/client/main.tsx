import { MutationCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { ApiError, setUnauthorizedHandler } from "@/lib/api";
import { formatClock } from "@/lib/format";
import { initTheme } from "@/stores/ui";
import "./index.css";
import { routeTree } from "./routeTree.gen";

initTheme();

// Failed actions become toasts (a 429 says when to retry). A mutation that
// shows its own error sets meta.handled.
const queryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (err, _vars, _ctx, mutation) => {
      if (mutation.meta?.handled) return;
      if (err instanceof ApiError && err.status === 401) return;
      const retry =
        err instanceof ApiError && err.retryAt ? ` Try again at ${formatClock(err.retryAt)}.` : "";
      toast.error(`${err instanceof Error ? err.message : "Request failed"}.${retry}`);
    },
  }),
});

const router = createRouter({ routeTree, context: { queryClient } });

// A 401 from any call: forget cached data and go to /login.
setUnauthorizedHandler(() => {
  queryClient.clear();
  void router.navigate({ to: "/login" });
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
