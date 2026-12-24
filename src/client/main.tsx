import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { FAST_POLL_MS } from "@shared/cadence";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { ApiError, setUnauthorizedHandler } from "@/lib/api";
import { formatClock } from "@/lib/format";
import { preloadScreens } from "@/lib/preloadScreens";
import { revalidateStale } from "@/lib/revalidateStale";
import { initTheme } from "@/stores/ui";
import "./index.css";
import { routeTree } from "./routeTree.gen";
// Listens from the first click on, before any dialog has loaded.
import "@/lib/clicked";

initTheme();

// Failed actions become toasts (a 429 says when to retry). A mutation that
// shows its own error sets meta.handled.
// staleTime: a screen change within one fast poll shows what is cached instead of
// asking again. Refetch intervals and invalidations are not affected by it.
const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onSuccess: revalidateStale(() => queryClient) }),
  defaultOptions: { queries: { staleTime: FAST_POLL_MS } },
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

// Hovering, focusing or touching a link fetches its chunks. No route has a data
// loader, so a preload never reaches the Deco (/_app only asks the panel who is
// signed in).
const router = createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent" });

preloadScreens(router, queryClient);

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
