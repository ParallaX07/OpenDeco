import { DDNS_PROVIDER_LABELS } from "@shared/schemas/nat";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/features/clients/dialogs";
import { Card, InfoRow } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { useDdns, useDdnsOff } from "./useLan";

// Read-only status plus turn-off. Setting DDNS up needs a provider account, which the
// panel never handles.
export function DdnsScreen() {
  const q = useDdns();
  const off = useDdnsOff();
  const [asking, setAsking] = useState(false);
  return (
    <Shell title="DDNS" area="ddns" q={q} backTo="/more/advanced">
      {(writesOn) => {
        const d = q.data;
        if (!d) return null;
        return (
          <>
            <Card>
              <InfoRow label="DDNS" value={d.enabled ? "On" : "Off"} />
              <InfoRow
                label="Provider"
                value={d.provider ? (DDNS_PROVIDER_LABELS[d.provider] ?? d.provider) : null}
              />
              <InfoRow label="Domain name" value={d.domain} />
              <InfoRow label="Status" value={d.status} />
            </Card>
            <p className="px-1 text-[13px] text-ink-muted">
              {d.writable.ok
                ? "Setting up DDNS needs an account with a provider, so it stays in the Deco app. The panel can only turn it off."
                : "Setting up or changing DDNS needs an account with a provider, so it stays in the Deco app. The panel only shows its status here."}
            </p>
            {d.writable.ok && (
              <Button
                variant="secondary"
                size="pill"
                className="w-full"
                disabled={!writesOn || !d.enabled || off.isPending}
                onClick={() => setAsking(true)}
              >
                Turn off DDNS
              </Button>
            )}
            <ConfirmDialog
              open={asking}
              onOpenChange={setAsking}
              title="Turn off DDNS?"
              description={
                <p>
                  The Deco stops updating your domain name. To turn it on again you need to set it
                  up in the Deco app with your provider account.
                </p>
              }
              confirmLabel="Turn off"
              danger
              pending={off.isPending}
              onConfirm={() => {
                off.mutate();
                setAsking(false);
              }}
            />
          </>
        );
      }}
    </Shell>
  );
}
