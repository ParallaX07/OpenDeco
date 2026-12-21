import { Shell } from "@/features/wan/AdvancedScreens";
import { Card, SwitchRow } from "@/features/ipv6/rows";
import { useSaveSwitch, useSwitch } from "./useLan";

function SwitchScreen(p: { kind: "upnp" | "sip-alg"; title: string; helper: string }) {
  const q = useSwitch(p.kind);
  const save = useSaveSwitch(p.kind);
  return (
    <Shell title={p.title} area="nat" q={q} backTo="/more/nat-forwarding">
      {(writesOn) => (
        <Card>
          <SwitchRow
            label={p.title}
            helper={p.helper}
            checked={q.data?.enabled ?? false}
            onChange={(enable) => save.mutate({ enable })}
            disabled={!writesOn || save.isPending}
          />
        </Card>
      )}
    </Shell>
  );
}

export const UpnpScreen = () => (
  <SwitchScreen
    kind="upnp"
    title="UPNP"
    helper="Lets devices on your network open ports on their own."
  />
);
export const SipAlgScreen = () => (
  <SwitchScreen
    kind="sip-alg"
    title="SIP ALG"
    helper="Helps some internet phone (VoIP) calls through the router."
  />
);
