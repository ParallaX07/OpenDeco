import type { ClientBand, ClientType, ClientView } from "@shared/schemas/clients";
import {
  Cable,
  Camera,
  CircleHelp,
  Cpu,
  Gamepad2,
  Laptop,
  Printer,
  Smartphone,
  Tablet,
  Tv,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatSpeed } from "@/lib/format";

export const TYPE_ICON: Record<ClientType, LucideIcon> = {
  phone: Smartphone,
  computer: Laptop,
  tablet: Tablet,
  tv: Tv,
  iot: Cpu,
  entertainment: Gamepad2,
  printer: Printer,
  camera: Camera,
  other: CircleHelp,
};

export const TYPE_LABEL: Record<ClientType, string> = {
  phone: "Phone",
  computer: "Computer",
  tablet: "Tablet",
  tv: "TV",
  iot: "Smart device",
  entertainment: "Entertainment",
  printer: "Printer",
  camera: "Camera",
  other: "Device",
};

export const bandLabel = (band: ClientBand): string =>
  band === "wired" ? "Wired" : band === "5" ? "5 GHz" : "2.4 GHz";

// "Deco-Node-2 · 5 GHz"
export function connectedTo(c: ClientView): string | null {
  if (!c.online) return null;
  const parts = [c.nodeName, c.band ? bandLabel(c.band) : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function signalWord(level: number | null): string {
  if (level === null) return "n/a";
  if (level <= 0) return "None";
  if (level === 1) return "Weak";
  if (level === 2) return "Medium";
  return "Strong";
}

export function TypeIcon({ type, className }: { type: ClientType; className?: string }) {
  const Icon = TYPE_ICON[type];
  return <Icon className={className} aria-hidden />;
}

// Three bars, filled up to the level (1 weak, 2 medium, 3 strong); the rest stay
// as faint outlines so every level reads as a signal icon. Wired shows a cable.
export function SignalIcon({ client }: { client: ClientView }) {
  if (client.band === "wired") {
    return <Cable className="size-5 text-ink-muted" aria-label="Wired" />;
  }
  if (client.signalLevel === null) return <span className="size-5" aria-hidden />;
  const lvl = Math.min(3, Math.max(0, client.signalLevel));
  const tone = lvl <= 1 ? "text-danger" : "text-ink-muted";
  return (
    <svg
      viewBox="0 0 20 20"
      className={`size-5 shrink-0 ${tone}`}
      role="img"
      aria-label={`Signal: ${signalWord(client.signalLevel)}`}
    >
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={2 + i * 6}
          y={12 - i * 4}
          width="4"
          height={6 + i * 4}
          rx="1"
          fill="currentColor"
          opacity={i < lvl ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}

// The row's speed column: download over upload, "Idle" when both are 0. The caller fixes its
// width, so polled numbers never move anything.
export function Speeds({ client }: { client: ClientView }) {
  if (client.downKBps === null) return null;
  if (client.downKBps === 0 && client.upKBps === 0) return <span>Idle</span>;
  return (
    <>
      <span className="block text-ink">↓ {formatSpeed(client.downKBps)}</span>
      <span className="block text-ink">↑ {formatSpeed(client.upKBps ?? 0)}</span>
    </>
  );
}

export function MeTag() {
  return (
    <Badge variant="me" className="h-5 shrink-0">
      Me
    </Badge>
  );
}

export const MASKED_MAC = "••:••:••:••:••:••";

// MACs are masked until the user asks, on every screen.
export const showMac = (mac: string, revealed: boolean): string => (revealed ? mac : MASKED_MAC);
