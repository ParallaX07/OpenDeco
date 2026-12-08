import { create } from "zustand";

export type Theme = "system" | "light" | "dark";
export type DialogName = "unlock-login" | "host-key" | "clear-writes" | null;

const THEME_KEY = "deco-panel-theme";

function readTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

type UiState = {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  dialog: DialogName;
  openDialog: (name: Exclude<DialogName, null>) => void;
  closeDialog: () => void;
  // Tablet icon rail: expanded over the content.
  railExpanded: boolean;
  setRailExpanded: (v: boolean) => void;
};

export const useUiStore = create<UiState>((set) => ({
  theme: readTheme(),
  setTheme: (theme) => {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // private window or blocked storage: the choice just lasts this visit
    }
    set({ theme });
  },
  dialog: null,
  openDialog: (dialog) => set({ dialog }),
  closeDialog: () => set({ dialog: null }),
  railExpanded: false,
  setRailExpanded: (railExpanded) => set({ railExpanded }),
}));

// `.dark` goes on <html>: follows the system unless the user picked a side.
export function applyTheme(theme: Theme): void {
  const systemDark =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle(
    "dark",
    theme === "dark" || (theme === "system" && systemDark),
  );
}

// Call once at startup; returns an unsubscribe.
export function initTheme(): () => void {
  const apply = () => applyTheme(useUiStore.getState().theme);
  apply();
  const mq =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)")
      : undefined;
  mq?.addEventListener("change", apply);
  const unsub = useUiStore.subscribe(apply);
  return () => {
    mq?.removeEventListener("change", apply);
    unsub();
  };
}
