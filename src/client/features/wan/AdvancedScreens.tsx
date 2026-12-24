import type { WriteArea } from "@shared/writeAreas";
import { zodResolver } from "@hookform/resolvers/zod";
import { AUTO_REVERT_NOTE } from "@shared/cadence";
import { IPTV_CONFIRM } from "@shared/schemas/iptv";
import {
  MAC_CLONE_CONFIRM,
  MAC_CLONE_MODES,
  MAC_CLONE_MODE_LABELS,
  macCloneSettingsSchema,
  normalizeMac,
  type MacCloneSettings,
  type MacCloneView,
} from "@shared/schemas/macClone";
import type { IptvView } from "@shared/schemas/iptv";
import {
  INTERNET_BACKUP_WARNING,
  WAN_PORT_CONFIRM,
  type WanPortView,
} from "@shared/schemas/wanPort";
import { Info } from "lucide-react";
import { useMemo, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { TypedConfirmDialog } from "@/components/TypedConfirmDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { OptionPicker, type Option } from "@/features/ipv6/OptionPicker";
import { Card, ChoiceRow, InfoRow, SectionLabel, SwitchRow } from "@/features/ipv6/rows";
import { useStatus } from "@/hooks/useStatus";
import { toastFirstFieldError } from "@/lib/forms";
import {
  useIptv,
  useMacClone,
  useSaveIptv,
  useSaveMacClone,
  useSaveWanPort,
  useWanPort,
} from "./useWan";

const yn = (v: boolean | null) => (v === null ? null : v ? "On" : "Off");
const SUBMIT_CLASS = "w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100";

// Shared frame: the sub-page bar, freshness, a skeleton while the first read
// loads, and the standing notices (writes off, or "not verified yet").
export function Shell(p: {
  title: string;
  area: WriteArea;
  backTo?: string;
  q: {
    isPending: boolean;
    error: unknown;
    data?: {
      readAt: number;
      stale: boolean;
      refreshing?: boolean;
      writable: { ok: boolean; reason: string | null };
    };
  };
  children: (writesOn: boolean) => React.ReactNode;
}) {
  const { data: status } = useStatus();
  const writesOn = status?.writes.includes(p.area) ?? false;
  const d = p.q.data;
  return (
    <div className="max-w-160">
      <SubPageBar title={p.title} backTo={p.backTo ?? "/more/advanced"} />
      <Freshness
        readAt={d?.readAt}
        stale={d?.stale || !!p.q.error}
        refreshing={d?.refreshing && !p.q.error}
      />
      <div className="flex flex-col gap-3">
        {p.q.isPending ? (
          <Skeleton className="h-40 w-full rounded-2xl" />
        ) : d ? (
          <>
            <WritesOffNote area={p.area} show={!writesOn && d.writable.ok} />
            {!d.writable.ok && (
              <Alert className="rounded-xl border-0 bg-surface-2" data-testid="unwritable">
                <Info aria-hidden />
                <AlertDescription>
                  {d.writable.reason}. This screen is read-only: the panel does not send these
                  changes until they have been verified on this Deco.
                </AlertDescription>
              </Alert>
            )}
            {/* Controls stay locked while the write is not verified, whatever DECO_WRITES says. */}
            {p.children(writesOn && d.writable.ok)}
          </>
        ) : (
          <Unavailable error={p.q.error} />
        )}
      </div>
    </div>
  );
}

const DISRUPTIVE = `The Deco re-applies its network settings, which can drop the internet connection. Stay on Ethernet and keep the Deco app ready on a phone. ${AUTO_REVERT_NOTE}`;

// --- MAC Clone ---

function MacCloneForm({ view, writesOn }: { view: MacCloneView; writesOn: boolean }) {
  const save = useSaveMacClone(view.version);
  const initial = useMemo<MacCloneSettings>(
    () => ({
      enable: view.enabled,
      cloneMode: view.cloneMode === "connected_device" ? "connected_device" : "custom",
      mac: view.mac ?? "",
    }),
    [view.enabled, view.cloneMode, view.mac],
  );
  const f = useForm<MacCloneSettings>({
    resolver: zodResolver(macCloneSettingsSchema),
    values: initial,
    resetOptions: { keepDirtyValues: true },
  });
  const [picker, setPicker] = useState<"mode" | "device" | null>(null);
  const [toConfirm, setToConfirm] = useState<MacCloneSettings | null>(null);
  const w = f.watch();
  const locked = !writesOn;
  const devices = view.devices ?? [];
  const device = devices.find((d) => normalizeMac(d.mac) === normalizeMac(w.mac));
  const deviceOptions: Option<string>[] = devices.map((d) => ({
    value: d.mac,
    label: d.name || "Unnamed device",
    hint: d.mac,
  }));
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={f.handleSubmit((v) => setToConfirm(v), toastFirstFieldError)}
      noValidate
    >
      <Card>
        <Controller
          control={f.control}
          name="enable"
          render={({ field }) => (
            <SwitchRow
              label="MAC Clone"
              helper="Presents another MAC address to your internet provider."
              checked={field.value}
              onChange={(v) => field.onChange(v)}
              disabled={locked}
            />
          )}
        />
      </Card>
      <>
        <Card>
          <ChoiceRow
            label="Clone From"
            value={MAC_CLONE_MODE_LABELS[w.cloneMode]}
            disabled={locked || !w.enable}
            onClick={() => setPicker("mode")}
          />
          {w.cloneMode === "connected_device" ? (
            <ChoiceRow
              label="Device"
              value={device?.name || (w.mac ? w.mac : "Pick a device")}
              disabled={locked || !w.enable || view.devices === null}
              onClick={() => setPicker("device")}
            />
          ) : (
            <FieldGroup className="gap-3 px-4 py-3">
              <Field>
                <FieldLabel htmlFor="mac">MAC Address</FieldLabel>
                <Input
                  id="mac"
                  className="h-11"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="AA-BB-CC-DD-EE-FF"
                  disabled={locked || !w.enable}
                  {...f.register("mac")}
                />
                <FieldDescription>A unicast address, six pairs of hex digits.</FieldDescription>
              </Field>
            </FieldGroup>
          )}
        </Card>
        <Alert className="rounded-xl border-0 bg-surface-2">
          <Info aria-hidden />
          <AlertDescription>
            Changing the MAC bounces the internet connection. A provider that binds to the old MAC
            may refuse the new one for a while.
          </AlertDescription>
        </Alert>
      </>
      <Button
        type="submit"
        size="pill"
        className={SUBMIT_CLASS}
        disabled={locked || !f.formState.isDirty || save.isPending}
      >
        Save
      </Button>
      <OptionPicker
        open={picker === "mode"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Clone From"
        value={w.cloneMode}
        options={MAC_CLONE_MODES.map((m) => ({ value: m, label: MAC_CLONE_MODE_LABELS[m] }))}
        onSelect={(v) => f.setValue("cloneMode", v, { shouldDirty: true })}
      />
      <OptionPicker
        open={picker === "device"}
        onOpenChange={(o) => !o && setPicker(null)}
        title="Device"
        value={w.mac}
        options={deviceOptions}
        onSelect={(v) => f.setValue("mac", v, { shouldDirty: true, shouldValidate: true })}
      />
      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && setToConfirm(null)}
        title={toConfirm?.enable ? "Turn MAC Clone on?" : "Turn MAC Clone off?"}
        description={<p>{DISRUPTIVE}</p>}
        expected={MAC_CLONE_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (toConfirm) save.mutate({ settings: toConfirm, confirm });
          setToConfirm(null);
        }}
      />
    </form>
  );
}

export function MacCloneScreen() {
  const q = useMacClone();
  return (
    <Shell title="MAC Clone" area="mac-clone" q={q}>
      {(writesOn) => q.data && <MacCloneForm view={q.data} writesOn={writesOn} />}
    </Shell>
  );
}

// --- WAN Port ---

function WanPortBody({ view, writesOn }: { view: WanPortView; writesOn: boolean }) {
  const save = useSaveWanPort(view.version);
  const isAuto = view.mode === "auto";
  const [auto, setAuto] = useState<boolean | null>(null);
  const [toConfirm, setToConfirm] = useState<boolean | null>(null);
  const linked = view.linkedPort;
  const canFix = linked !== null && linked >= 0;
  const shown = auto ?? isAuto;
  const dirty = auto !== null && auto !== isAuto;
  return (
    <>
      <Card>
        <SwitchRow
          label="Auto"
          helper={
            canFix
              ? `Off pins the port the modem is on (port ${linked}). Other ports cannot be fixed here.`
              : "The Deco reports no linked port, so a port cannot be fixed."
          }
          checked={shown}
          onChange={setAuto}
          disabled={!writesOn || (!canFix && shown) || save.isPending}
        />
        <InfoRow
          label="Fixed Port"
          value={view.fixedPort === null || view.fixedPort < 0 ? "None" : String(view.fixedPort)}
        />
        <InfoRow label="Linked Port" value={linked === null ? null : String(linked)} />
      </Card>
      <SectionLabel>Ports</SectionLabel>
      <Card>
        {view.ports.map((p) => (
          <InfoRow
            key={p.port}
            label={`Port ${p.port}${p.isIptv ? " (IPTV)" : ""}`}
            value={p.speedMbps === null ? "No link" : `${p.speedMbps} Mbps`}
          />
        ))}
      </Card>
      <Button
        type="button"
        size="pill"
        className={SUBMIT_CLASS}
        disabled={!writesOn || !dirty || save.isPending}
        onClick={() => setToConfirm(shown)}
      >
        Save
      </Button>
      <TypedConfirmDialog
        open={toConfirm !== null}
        onOpenChange={(o) => !o && setToConfirm(null)}
        title={
          toConfirm ? "Let the Deco pick the WAN port?" : `Fix the WAN port to port ${linked}?`
        }
        description={
          <div className="flex flex-col gap-3">
            <p>
              {DISRUPTIVE} Choosing the wrong port makes the Deco treat the modem's port as LAN; if
              that happens, move the modem cable to the pinned port or use the Deco app.
            </p>
            {toConfirm && <p>{INTERNET_BACKUP_WARNING}</p>}
          </div>
        }
        expected={WAN_PORT_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          if (toConfirm !== null) {
            save.mutate(
              toConfirm
                ? { mode: "auto", confirm }
                : { mode: "fixed", port: linked ?? undefined, confirm },
            );
          }
          setToConfirm(null);
          setAuto(null);
        }}
      />
    </>
  );
}

export function WanPortScreen() {
  const q = useWanPort();
  return (
    <Shell title="WAN Port" area="wan-port" q={q}>
      {(writesOn) => q.data && <WanPortBody view={q.data} writesOn={writesOn} />}
    </Shell>
  );
}

// --- IPTV/VLAN ---

function IptvBody({ view, writesOn }: { view: IptvView; writesOn: boolean }) {
  const save = useSaveIptv(view.version);
  const [toConfirm, setToConfirm] = useState(false);
  const on = view.vlanEnabled === true || view.vlanIptvEnabled === true;
  return (
    <>
      <Card>
        <InfoRow label="IPTV/VLAN" value={yn(view.iptvEnabled)} />
        <InfoRow label="Mode" value={view.mode} />
        <InfoRow label="VLAN ID" value={view.vlanId} />
        <InfoRow label="Priority" value={view.vlanPriority} />
        <InfoRow label="IPTV Port" value={view.portMode} />
      </Card>
      <SectionLabel>Internet VLAN</SectionLabel>
      <Card>
        <InfoRow label="Internet VLAN" value={yn(view.vlanEnabled)} />
        <InfoRow label="IPTV VLAN" value={yn(view.vlanIptvEnabled)} />
        <InfoRow label="802.1Q Tag Supported" value={yn(view.vlanSupported)} />
      </Card>
      <p className="px-1 text-[13px] text-ink-muted">
        Turning on an Internet VLAN or IPTV is not supported yet. This screen can only switch
        IPTV/VLAN off, or write the off state back.
      </p>
      <Button
        type="button"
        size="pill"
        className={SUBMIT_CLASS}
        disabled={!writesOn || !view.canWriteOff || save.isPending}
        onClick={() => setToConfirm(true)}
      >
        {on ? "Turn off IPTV/VLAN" : "Write back off state"}
      </Button>
      <TypedConfirmDialog
        open={toConfirm}
        onOpenChange={setToConfirm}
        title={on ? "Turn IPTV/VLAN off?" : "Write the IPTV/VLAN off state back?"}
        description={
          <p>
            {DISRUPTIVE} The off body does not carry the IPTV port map; the panel checks that the
            Deco kept it.
          </p>
        }
        expected={IPTV_CONFIRM}
        confirmLabel="Apply"
        pending={save.isPending}
        onConfirm={(confirm) => {
          save.mutate({ action: "off", confirm });
          setToConfirm(false);
        }}
      />
    </>
  );
}

export function IptvScreen() {
  const q = useIptv();
  return (
    <Shell title="IPTV/VLAN" area="iptv" q={q}>
      {(writesOn) => q.data && <IptvBody view={q.data} writesOn={writesOn} />}
    </Shell>
  );
}
