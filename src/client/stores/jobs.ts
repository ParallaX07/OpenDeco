import type { JobView } from "@shared/schemas/jobs";
import { create } from "zustand";

const TERMINAL = new Set<JobView["state"]>(["done", "restored", "failed"]);
// A done write whose rollback still waits for Keep Changes is not settled.
export const isSettled = (job: JobView): boolean =>
  TERMINAL.has(job.state) && job.rollback?.state !== "pending";
export const isTerminal = (state: JobView["state"]): boolean => TERMINAL.has(state);

// The write job the status area shows. The server owns job data (polled with
// TanStack Query); this holds which job is tracked and its last known view.
type JobsState = {
  trackedId: number | null;
  // The last job cleared from the area; a lagging status poll must not bring it back.
  clearedId: number | null;
  current: JobView | null;
  // A feature calls this with the job id its write returned.
  track: (id: number) => void;
  setCurrent: (view: JobView) => void;
  clear: () => void;
  // The job whose Revert waits for the typed word (reverting would turn IPv6 back on).
  revertAskId: number | null;
  askRevert: (id: number | null) => void;
};

export const useJobsStore = create<JobsState>((set, get) => ({
  trackedId: null,
  clearedId: null,
  current: null,
  revertAskId: null,
  askRevert: (revertAskId) => set({ revertAskId }),
  track: (id) => {
    if (get().trackedId !== id && get().clearedId !== id) set({ trackedId: id, current: null });
  },
  setCurrent: (current) => {
    if (current.id === get().trackedId) set({ current });
  },
  clear: () =>
    set((s) => ({ trackedId: null, clearedId: s.trackedId ?? s.clearedId, current: null })),
}));
