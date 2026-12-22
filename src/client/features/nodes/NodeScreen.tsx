import { zodResolver } from "@hookform/resolvers/zod";
import {
  CUSTOM_LOCATION,
  CUSTOM_LOCATION_MAX,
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { OptionPicker } from "@/features/ipv6/OptionPicker";
import { Card, ChoiceRow, InfoRow } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { toastFirstFieldError } from "@/lib/forms";
import { RebootButton } from "./RebootButton";
import { useNodes, useSaveLocation } from "./useNodes";

const OPTIONS = locationFormSchema.shape.location.options.map((v) => ({
  value: v,
  label: locationLabel(v),
}));

const formValues = (node: NodeDetail): LocationForm => {
  const preset = LOCATION_PRESETS.find((p) => p === node.location);
  // A location the panel does not offer shows as a custom name.
  return preset ? { location: preset, name: "" } : { location: CUSTOM_LOCATION, name: node.name };
};

function LocationCard({ node, writesOn }: { node: NodeDetail; writesOn: boolean }) {
  const save = useSaveLocation();
  const [picking, setPicking] = useState(false);
  const values = useMemo(
    () => formValues(node),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only these fields shape the form
    [node.location, node.name],
  );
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
        save.mutate(
          v.location === CUSTOM_LOCATION
            ? { id: node.id, location: v.location, name: v.name }
            : { id: node.id, location: v.location },
          { onSuccess: () => f.reset(v) },
        );
      }, toastFirstFieldError)}
    >
      <Card>
        <ChoiceRow
          label="Location"
          value={locationLabel(location)}
          disabled={!writesOn}
          onClick={() => setPicking(true)}
        />
        {location === CUSTOM_LOCATION && (
          <FieldGroup className="gap-3 px-4 py-3">
            <Field>
              <FieldLabel htmlFor="location-name">Name</FieldLabel>
              <Input
                id="location-name"
                className="h-11"
                autoComplete="off"
                maxLength={CUSTOM_LOCATION_MAX}
                disabled={!writesOn}
                {...f.register("name")}
              />
            </Field>
          </FieldGroup>
        )}
      </Card>
      <Button
        type="submit"
        size="pill"
        className="w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100"
        disabled={!writesOn || !f.formState.isDirty || save.isPending}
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

function Detail({ view, id, writesOn }: { view: NodesView; id: string; writesOn: boolean }) {
  const node = view.nodes.find((n) => n.id === id);
  if (!node) return <p className="px-1 text-sm text-ink-muted">There is no Deco with this id.</p>;
  return (
    <>
      <Card>
        <InfoRow label="Status" value={node.online ? "Online" : "Offline"} />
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
    </>
  );
}

export function NodeScreen({ id }: { id: string }) {
  const q = useNodes();
  const name = q.data?.nodes.find((n) => n.id === id)?.name ?? "Deco";
  return (
    <Shell title={name} area="nodes" q={q} backTo="/">
      {(writesOn) => q.data && <Detail view={q.data} id={id} writesOn={writesOn} />}
    </Shell>
  );
}
