import { macKey } from "@shared/mac";
import type { ClientView } from "@shared/schemas/clients";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemTitle } from "@/components/ui/item";
import { Card, SectionLabel } from "@/features/ipv6/rows";
import { useClientIpv6 } from "@/hooks/useNetwork";
import { formatSpeed } from "@/lib/format";
import { ENTRANCE_MS } from "@/lib/useEntrance";
import { cn } from "cn";
import { ClientActions } from "./ClientActions";
import { ClientDiagnosis } from "./ClientDiagnosis";
import { ipv6ByMac } from "./ClientList";
import { bandLabel, MeTag, showMac, signalWord, TYPE_LABEL } from "./clientUi";

// Later features, shown as read-only rows so the screen matches the app.
const COMING = ["Family Member"] as const;

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] text-ink-muted">{label}</div>
      <div className="text-[22px] leading-8 font-[350] tracking-[-0.02em] whitespace-nowrap tabular-nums">
        {value}
      </div>
      {note ? <div className="text-xs text-ink-muted tabular-nums">{note}</div> : null}
    </div>
  );
}

// A detail row: quiet label, the value where the eye goes. The colon is for screen readers.
function Fact({
  label,
  testId,
  children,
}: {
  label: string;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <Item size="row" className="justify-between gap-4">
      <p className="flex min-w-0 flex-1 items-center justify-between gap-4" data-testid={testId}>
        <span className="shrink-0 text-[13px] text-ink-muted">
          {label}
          <span className="sr-only">: </span>
        </span>
        <span className="min-w-0 text-right break-all tabular-nums">{children}</span>
      </p>
    </Item>
  );
}

// Every address in full, one a line. The first line is there while loading.
function Ipv6Fact({ mac }: { mac: string }) {
  const { data, isPending } = useClientIpv6();
  const [first, ...rest] = ipv6ByMac(data).get(macKey(mac)) ?? [];
  return (
    <Fact label="IPv6" testId="client-ipv6">
      <span className="select-all">{first ?? (isPending ? "\u00a0" : "n/a")}</span>
      {rest.map((ip) => (
        <span key={ip} className="block select-all">
          {ip}
        </span>
      ))}
    </Fact>
  );
}

export function ClientDetail({ client }: { client: ClientView }) {
  // Masked by default, like the WAN IP; the reveal lasts for this client only.
  const [revealed, setRevealed] = useState<string | null>(null);
  const macShown = revealed === client.mac;
  // The sections settle once, when the detail opens: a later poll must not replay it.
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpening(false), ENTRANCE_MS);
    return () => clearTimeout(timer);
  }, []);
  const node = client.nodeName
    ? `${client.nodeName}${client.band ? ` (${bandLabel(client.band)})` : ""}`
    : null;
  return (
    <div
      className={cn("flex flex-col gap-3", opening && "settle-children")}
      data-testid="client-detail"
    >
      <header className="pr-10">
        <div className="flex items-center gap-2">
          <h2 className="min-w-0 text-[22px] leading-7 font-[550] tracking-[-0.02em] break-all">
            {client.name}
          </h2>
          {client.isMe ? <MeTag /> : null}
        </div>
        <p className="text-[13px] text-ink-muted">
          {[TYPE_LABEL[client.type], client.online ? "Online" : "Offline", client.online && node]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </header>
      {client.online ? (
        <div className="grid grid-cols-3 gap-3 py-2">
          <Stat
            label="Download"
            value={client.downKBps === null ? "n/a" : formatSpeed(client.downKBps)}
          />
          <Stat
            label="Upload"
            value={client.upKBps === null ? "n/a" : formatSpeed(client.upKBps)}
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
            note={client.signalDbm === null ? undefined : `${client.signalDbm} dBm`}
          />
        </div>
      ) : null}
      <ClientActions
        client={client}
        details={
          <>
            {client.online ? (
              <ClientDiagnosis mac={client.mac} wired={client.band === "wired"} />
            ) : null}
            <SectionLabel>Details</SectionLabel>
            <Card>
              <Fact label="IP">
                <span className="select-all">{client.ip ?? "n/a"}</span>
              </Fact>
              <Ipv6Fact mac={client.mac} />
              <Fact label="MAC">
                <span className="flex items-center justify-end gap-1">
                  <span className="font-mono text-sm select-all" data-testid="client-mac">
                    {showMac(client.mac, macShown)}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-touch"
                    className="-my-2 -mr-3 text-ink-muted"
                    onClick={() => setRevealed(macShown ? null : client.mac)}
                    aria-label={macShown ? "Hide MAC" : "Show MAC"}
                    aria-pressed={macShown}
                  >
                    {macShown ? <EyeOff /> : <Eye />}
                  </Button>
                </span>
              </Fact>
              <Fact label="Vendor">
                <span className="select-all">{client.vendor ?? "n/a"}</span>
              </Fact>
              {COMING.map((label) => (
                <Item key={label} size="row" className="justify-between gap-4 text-ink-muted">
                  <ItemTitle className="font-normal">{label}</ItemTitle>
                  <ItemActions className="text-[13px]">Coming</ItemActions>
                </Item>
              ))}
            </Card>
          </>
        }
      />
    </div>
  );
}
