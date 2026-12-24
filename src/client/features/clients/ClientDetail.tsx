import { macKey } from "@shared/mac";
import type { ClientView } from "@shared/schemas/clients";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemGroup, ItemTitle } from "@/components/ui/item";
import { useClientIpv6 } from "@/hooks/useNetwork";
import { formatSpeed } from "@/lib/format";
import { ClientActions } from "./ClientActions";
import { ClientDiagnosis } from "./ClientDiagnosis";
import { ipv6ByMac } from "./ClientList";
import { bandLabel, MeTag, showMac, signalWord, TYPE_LABEL, TypeIcon } from "./clientUi";

// Later features, shown as read-only rows so the screen matches the app.
const COMING = ["Family Member"] as const;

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

// Every address in full, one a line. The first line is there while loading.
function Ipv6Fact({ mac }: { mac: string }) {
  const { data, isPending } = useClientIpv6();
  const [first, ...rest] = ipv6ByMac(data).get(macKey(mac)) ?? [];
  const address = "break-all text-ink select-all";
  return (
    <p className="text-[13px] text-ink-muted" data-testid="client-ipv6">
      IPv6: <span className={address}>{first ?? (isPending ? "\u00a0" : "n/a")}</span>
      {rest.map((ip) => (
        <span key={ip} className={`block ${address}`}>
          {ip}
        </span>
      ))}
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
            {showMac(client.mac, macShown)}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full"
            onClick={() => setRevealed(macShown ? null : client.mac)}
            aria-label={macShown ? "Hide MAC" : "Show MAC"}
            aria-pressed={macShown}
          >
            {macShown ? <EyeOff /> : <Eye />}
          </Button>
        </p>
        <Fact label="IP" value={client.ip} />
        <Ipv6Fact mac={client.mac} />
        <Fact label="Vendor" value={client.vendor} />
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
      <ClientActions client={client} />
      {client.online ? <ClientDiagnosis mac={client.mac} wired={client.band === "wired"} /> : null}
      <ItemGroup className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface-2">
        {COMING.map((label) => (
          <Item key={label} size="row" className="min-h-12 text-ink-muted">
            <ItemTitle className="flex-1 text-[15px] font-normal">{label}</ItemTitle>
            <ItemActions className="text-[12px]">
              Coming
              <ChevronRight className="size-4" aria-hidden />
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}
