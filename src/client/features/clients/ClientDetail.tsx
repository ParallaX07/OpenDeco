import type { ClientView } from "@shared/schemas/clients";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { formatSpeed } from "@/lib/format";
import { bandLabel, MeTag, signalWord, TYPE_LABEL, TypeIcon } from "./clientUi";

// Phase 6 / 8 features, shown as read-only rows so the screen matches the app.
const COMING = [
  "High Priority",
  "Family Member",
  "Device Isolation",
  "Specified Connection",
  "Mesh Technology",
] as const;

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex-1 rounded-xl bg-surface-2 px-3 py-2 text-center">
      <div className="text-[12px] text-ink-muted">{label}</div>
      <div className={`text-[15px] font-semibold tabular-nums ${tone ?? ""}`}>{value}</div>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | null }) {
  return (
    <p className="text-[13px] text-ink-muted">
      {label}: <span className="text-ink select-all">{value ?? "n/a"}</span>
    </p>
  );
}

export function ClientDetail({ client }: { client: ClientView }) {
  // Masked by default, like the WAN IP; the reveal lasts for this client only.
  const [revealed, setRevealed] = useState<string | null>(null);
  const macShown = revealed === client.mac;
  const node = client.nodeName
    ? `${client.nodeName}${client.band ? ` (${bandLabel(client.band)})` : ""}`
    : null;
  return (
    <div className="flex flex-col gap-4" data-testid="client-detail">
      <div className="flex flex-col items-center gap-1 pt-2 text-center">
        <span className="grid size-16 place-items-center rounded-full bg-brand-tonal text-brand-ink">
          <TypeIcon type={client.type} className="size-8" />
        </span>
        <div className="flex max-w-full items-center gap-2">
          <h2 className="min-w-0 text-xl font-semibold break-all">{client.name}</h2>
          {client.isMe ? <MeTag /> : null}
        </div>
        <p className="text-[13px] text-ink-muted">
          {TYPE_LABEL[client.type]} · {client.online ? "Online" : "Offline"}
        </p>
        {client.online ? <Fact label="Connected to" value={node} /> : null}
        <p className="flex items-center gap-1 text-[13px] text-ink-muted">
          MAC:{" "}
          <span className="text-ink select-all" data-testid="client-mac">
            {macShown ? client.mac : "••:••:••:••:••:••"}
          </span>
          <button
            type="button"
            onClick={() => setRevealed(macShown ? null : client.mac)}
            aria-label={macShown ? "Hide MAC" : "Show MAC"}
            aria-pressed={macShown}
            className="grid size-8 place-items-center rounded-full outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {macShown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </p>
        <Fact label="IP" value={client.ip} />
      </div>
      <div className="flex gap-2">
        <Stat
          label="Download"
          value={client.downKBps === null ? "n/a" : formatSpeed(client.downKBps)}
          tone="text-down"
        />
        <Stat
          label="Upload"
          value={client.upKBps === null ? "n/a" : formatSpeed(client.upKBps)}
          tone="text-up"
        />
        <Stat
          label="Signal"
          value={
            client.signalLevel === null
              ? client.band === "wired"
                ? "Wired"
                : "n/a"
              : signalWord(client.signalLevel)
          }
        />
      </div>
      {client.signalDbm !== null ? (
        <p className="-mt-2 text-center text-[12px] text-ink-muted tabular-nums">
          {client.signalDbm} dBm
        </p>
      ) : null}
      <ul className="overflow-hidden rounded-2xl bg-surface-2">
        {COMING.map((label) => (
          <li
            key={label}
            className="flex min-h-12 items-center gap-3 border-b border-line px-4 last:border-b-0"
          >
            <span className="flex-1 text-[15px] text-ink-muted">{label}</span>
            <span className="text-[12px] text-ink-muted">Coming</span>
            <ChevronRight className="size-4 text-ink-muted" aria-hidden />
          </li>
        ))}
      </ul>
    </div>
  );
}
