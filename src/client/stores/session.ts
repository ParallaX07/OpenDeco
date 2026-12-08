import { create } from "zustand";

// Banner view state only. The status itself is server data (TanStack Query).
type SessionUiState = {
  // The detail overlay under the banner is open.
  expanded: boolean;
  toggleExpanded: () => void;
  setExpanded: (v: boolean) => void;
  // Notice keys the user dismissed (e.g. "stale-jobs:3,4"), until they change.
  dismissed: string[];
  dismiss: (key: string) => void;
};

export const useSessionUiStore = create<SessionUiState>((set) => ({
  expanded: false,
  toggleExpanded: () => set((s) => ({ expanded: !s.expanded })),
  setExpanded: (expanded) => set({ expanded }),
  dismissed: [],
  dismiss: (key) =>
    set((s) => (s.dismissed.includes(key) ? s : { dismissed: [...s.dismissed, key] })),
}));
