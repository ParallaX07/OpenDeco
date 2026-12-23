import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import { preloadWaiting, whenIdle } from "./lazy";

const TABS = ["/_app/", "/_app/clients", "/_app/more/"];
const CHECK_MS = 500;

// Once the first screen has its data and the browser is idle, fetch the bottom-tab
// screens and the dialogs they use. Chunks only: loadRouteChunk runs no beforeLoad or
// loader, so no API call is made.
export function preloadScreens(router: AnyRouter, client: QueryClient): void {
  const load = async () => {
    const routes = router.routesById as Record<string, Parameters<AnyRouter["loadRouteChunk"]>[0]>;
    // The tabs first: their modules register the dialogs that preloadWaiting fetches.
    for (const id of TABS) {
      await router.loadRouteChunk(routes[id]!);
      await new Promise<void>((done) => whenIdle(done));
    }
    preloadWaiting();
  };
  const check = () => {
    if (client.isFetching()) setTimeout(check, CHECK_MS);
    // A failed chunk is fetched again when it is needed.
    else whenIdle(() => void load().catch(() => {}));
  };
  const start = () => void setTimeout(check, CHECK_MS);
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
