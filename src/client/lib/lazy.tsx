import { lazy, Suspense, useState, type ComponentType } from "react";

export function whenIdle(run: () => void): void {
  // Safari has no requestIdleCallback.
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 2000 });
  else setTimeout(run, 200);
}

// Chunks still waiting for the first input or the first idle moment.
const waiting = new Set<() => void>();
let settled = false;

// Fetches a chunk on the first tap or key press, or once the first screen is idle
// (preloadWaiting), so nothing competes with the first load. Chunks only: nothing here
// calls the API.
export function preloadOnInput(load: () => Promise<unknown>): void {
  if (typeof window === "undefined") return;
  const events = ["pointerdown", "keydown"] as const;
  const run = () => {
    for (const e of events) window.removeEventListener(e, run, true);
    waiting.delete(run);
    void load().catch(() => {});
  };
  if (settled) return whenIdle(run);
  waiting.add(run);
  for (const e of events) window.addEventListener(e, run, true);
}

// The first screen is up: fetch what is waiting, and from now on anything registered
// later (another screen's dialogs) as soon as the browser is idle.
export function preloadWaiting(): void {
  settled = true;
  // One chunk per idle moment, so parsing them does not add up to one long task.
  for (const run of waiting) whenIdle(run);
}

// A component in its own chunk. Once the chunk has arrived, the next mount renders it
// directly: React.lazy would still suspend once, and React holds that reveal back 300 ms.
function chunked<P>(load: () => Promise<ComponentType<P>>) {
  let loaded: ComponentType<P> | undefined;
  const module = () =>
    load().then((c) => {
      loaded = c;
      return { default: c };
    });
  const Lazy = lazy(module) as unknown as ComponentType<P>;
  preloadOnInput(module);
  return () => loaded ?? Lazy;
}

// A lazy component to be placed inside the caller's own Suspense.
export function lazyPart<P extends object>(load: () => Promise<ComponentType<P>>) {
  const pick = chunked(load);
  return function LazyPart(props: P) {
    // Fixed per mount, so a chunk arriving later does not remount it.
    const [Part] = useState(pick);
    return <Part {...props} />;
  };
}

// A dialog in its own chunk. Renders nothing until first opened, then stays mounted so
// the close animation and its state behave as before.
export function lazyDialog<P extends { open: boolean }>(load: () => Promise<ComponentType<P>>) {
  const pick = chunked(load);
  return function LazyDialog(props: P) {
    const [Dialog, setDialog] = useState(() => (props.open ? pick() : null));
    if (props.open && !Dialog) setDialog(() => pick());
    return Dialog ? (
      <Suspense fallback={null}>
        <Dialog {...props} />
      </Suspense>
    ) : null;
  };
}
