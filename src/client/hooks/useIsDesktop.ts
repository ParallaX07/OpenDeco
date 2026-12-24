import { useCallback, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (cb: () => void) => {
      if (typeof window.matchMedia !== "function") return () => {};
      const mq = window.matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}

// Tailwind's `md` breakpoint: where the sidebar rail replaces the bottom tabs, choices
// drop down and forms open in the right panel instead of a bottom sheet.
export function useIsWide(): boolean {
  return useMediaQuery("(min-width: 768px)");
}

// Tailwind's `lg` breakpoint: where lists become master/detail.
export function useIsDesktop(): boolean {
  return useMediaQuery("(min-width: 1024px)");
}
