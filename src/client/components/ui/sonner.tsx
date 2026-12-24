import { useUiStore } from "@/stores/ui";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from "lucide-react";

const ICON = "flex animate-in fade-in-0 duration-(--dur-in) ease-out";

const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useUiStore((s) => s.theme);

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      // Each icon fades in, so a loading toast that turns into success crossfades; success also
      // pulses once.
      icons={{
        success: (
          <span className={ICON}>
            <CircleCheckIcon className="confirm-pulse size-4 text-ok" />
          </span>
        ),
        info: (
          <span className={ICON}>
            <InfoIcon className="size-4" />
          </span>
        ),
        warning: (
          <span className={ICON}>
            <TriangleAlertIcon className="size-4 text-warn" />
          </span>
        ),
        error: (
          <span className={ICON}>
            <OctagonXIcon className="size-4 text-danger" />
          </span>
        ),
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          "--normal-bg": "var(--raised)",
          "--normal-text": "var(--ink)",
          "--normal-border": "var(--line)",
          "--border-radius": "var(--radius-xl)",
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: "cn-toast shadow-lg!",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
