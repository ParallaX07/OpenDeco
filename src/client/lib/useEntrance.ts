import { useEffect, useState } from "react";

// Mirrors --stagger, --dur-in and the step cap of .settle-children in index.css.
const STAGGER_MS = 30;
const STAGGER_STEPS = 8;
const SETTLE_MS = 180;
// Slack so the last row is never cut off by a late first frame.
const SLACK_MS = 60;
export const ENTRANCE_MS = (STAGGER_STEPS - 1) * STAGGER_MS + SETTLE_MS + SLACK_MS;

/**
 * "settle-children" for the one time content replaces its skeleton, then nothing: a refetch, a
 * re-sort or a moved row never replays it. Cached data at mount gets no entrance.
 */
export function useEntrance(ready: boolean): string | undefined {
  const [phase, setPhase] = useState<"cached" | "waiting" | "playing" | "done">(
    ready ? "cached" : "waiting",
  );
  // Adjusted during render so the class is on the very first frame of the content.
  if (!ready && phase === "cached") setPhase("waiting");
  if (ready && phase === "waiting") setPhase("playing");

  useEffect(() => {
    if (phase !== "playing") return;
    const timer = setTimeout(() => setPhase("done"), ENTRANCE_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  return phase === "playing" ? "settle-children" : undefined;
}
