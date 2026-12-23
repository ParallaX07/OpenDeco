import { lazy, Suspense, useState, type ComponentType } from "react";

// Fetches a chunk on the first tap or key press: nothing competes with the first
// load, and the chunk is on its way before the click that needs it lands.
// Chunks only: nothing here calls the API.
export function preloadOnInput(load: () => Promise<unknown>): void {
  if (typeof window === "undefined") return;
  const events = ["pointerdown", "keydown"] as const;
  const run = () => {
    for (const e of events) window.removeEventListener(e, run, true);
    void load().catch(() => {});
  };
  for (const e of events) window.addEventListener(e, run, true);
}

// A dialog whose chunk is loaded on the first input. Renders nothing until first opened,
// then stays mounted so the close animation and its state behave as before.
export function lazyDialog<P extends { open: boolean }>(load: () => Promise<ComponentType<P>>) {
  const module = () => load().then((c) => ({ default: c }));
  const Lazy = lazy(module) as unknown as ComponentType<P>;
  preloadOnInput(module);
  return function LazyDialog(props: P) {
    const [used, setUsed] = useState(props.open);
    if (props.open && !used) setUsed(true);
    return used ? (
      <Suspense fallback={null}>
        <Lazy {...props} />
      </Suspense>
    ) : null;
  };
}
