import { zodResolver } from "@hookform/resolvers/zod";
import {
  LOCATION_PRESETS,
  locationFormSchema,
  locationLabel,
  type LocationForm,
  type NodeDetail,
  type NodesView,
} from "@shared/schemas/nodes";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Item, ItemTitle } from "@/components/ui/item";
import { OptionPicker } from "@/features/ipv6/OptionPicker";
import { Card, ChoiceRow, InfoRow } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { toastFirstFieldError } from "@/lib/forms";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { RebootButton } from "./RebootButton";
import { useNodes, useSaveLocation } from "./useNodes";

const OPTIONS = locationFormSchema.shape.location.options.map((v) => ({
  value: v,
  label: locationLabel(v),
}));

function LocationCard({ node, writesOn }: { node: NodeDetail; writesOn: boolean }) {
  const save = useSaveLocation();
  const [picking, setPicking] = useState(false);
  // A name set in the Deco app (or a location not offered) is shown but never changed here: the
  // panel could not send it back.
  const preset = LOCATION_PRESETS.find((p) => p === node.location);
  const values = useMemo(() => ({ location: preset ?? LOCATION_PRESETS[0] }), [preset]);
  const f = useForm<LocationForm>({
    resolver: zodResolver(locationFormSchema),
    values,
    resetOptions: { keepDirtyValues: true },
  });
  const location = f.watch("location");
  return (
    <form
      className="flex flex-col gap-3"
      noValidate
      onSubmit={f.handleSubmit((v) => {
        save.mutate({ id: node.id, ...v }, { onSuccess: () => f.reset(v) });
      }, toastFirstFieldError)}
    >
      <Card>
        <ChoiceRow
          label="Location"
          value={preset ? locationLabel(location) : node.name}
          disabled={!writesOn || !preset}
          onClick={() => setPicking(true)}
        />
      </Card>
      {!preset && (
        <p className="text-[13px] text-ink-muted">Set in the Deco app. Change it there.</p>
      )}
      <Button
        type="submit"
        size="pill"
        className="w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100"
        disabled={!writesOn || !preset || !f.formState.isDirty || save.isPending}
      >
        Save
      </Button>
      <OptionPicker
        open={picking}
        onOpenChange={setPicking}
        title="Location"
        value={location}
        options={OPTIONS}
        onSelect={(v) => f.setValue("location", v, { shouldDirty: true })}
      />
    </form>
  );
}

function Detail({
  view,
  id,
  writesOn,
  entrance,
}: {
  view: NodesView;
  id: string;
  writesOn: boolean;
  entrance?: string;
}) {
  const node = view.nodes.find((n) => n.id === id);
  if (!node) return <p className="text-[13px] text-ink-muted">There is no Deco with this id.</p>;
  return (
    <div className={cn("flex flex-col gap-3", entrance)}>
      <Card>
        <Item size="row" className="justify-between gap-4">
          <ItemTitle>Status</ItemTitle>
          <span className="flex items-center gap-2 text-[13px]">
            <span
              className={cn("size-2 rounded-full", node.online ? "bg-ok" : "bg-danger")}
              aria-hidden
            />
            {node.online ? "Online" : "Offline"}
          </span>
        </Item>
        <InfoRow label="Role" value={node.role === "main" ? "Main" : "Satellite"} />
        <InfoRow label="Model" value={node.model} />
        <InfoRow label="IP Address" value={node.ip} />
        <InfoRow label="MAC Address" value={node.mac} />
        <InfoRow label="Firmware" value={node.firmware} />
      </Card>
      <LocationCard key={node.id} node={node} writesOn={writesOn} />
      <RebootButton
        label="Reboot This Deco"
        targets={node.online ? [node] : []}
        writable={view.reboot}
      />
    </div>
  );
}

export function NodeScreen({ id }: { id: string }) {
  const q = useNodes();
  const entrance = useEntrance(!!q.data);
  const name = q.data?.nodes.find((n) => n.id === id)?.name ?? "Deco";
  return (
    <Shell title={name} area="nodes" q={q} backTo="/">
      {(writesOn) =>
        q.data && <Detail view={q.data} id={id} writesOn={writesOn} entrance={entrance} />
      }
    </Shell>
  );
}
