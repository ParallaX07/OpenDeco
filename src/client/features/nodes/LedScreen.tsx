import {
  LED_MODES,
  LED_MODE_LABELS,
  minutesToTime,
  type LedMode,
  type LedView,
} from "@shared/schemas/nodes";
import { NOT_VERIFIED_HINT } from "@shared/schemas/hints";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { RadioList } from "@/features/ipv6/OptionPicker";
import { Card, InfoRow, SectionLabel } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { useLed, useSaveLed } from "./useNodes";

function LedForm({
  view,
  writesOn,
  entrance,
}: {
  view: LedView;
  writesOn: boolean;
  entrance?: string;
}) {
  const save = useSaveLed();
  const [picked, setPicked] = useState<LedMode | null>(null);
  const mode = picked ?? view.mode;
  const dirty = mode !== view.mode;
  return (
    <form
      className={cn("flex flex-col gap-3", entrance)}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ mode }, { onSettled: () => setPicked(null) });
      }}
    >
      <SectionLabel>LED Status</SectionLabel>
      <RadioList
        label="LED Status"
        value={mode}
        onSelect={setPicked}
        options={LED_MODES.map((m) => ({
          value: m,
          label: LED_MODE_LABELS[m],
          disabled: !writesOn || (m !== view.mode && !view.allowed[m]),
          hint:
            m !== view.mode && !view.allowed[m] && view.writable.ok ? NOT_VERIFIED_HINT : undefined,
        }))}
      />
      <Card>
        <InfoRow
          label="Scheduled Off"
          value={`${minutesToTime(view.timeBegin)} to ${minutesToTime(view.timeEnd)} (router time)`}
        />
      </Card>
      <Button
        type="submit"
        size="pill"
        className="w-full disabled:bg-surface-2 disabled:text-ink-muted disabled:opacity-100"
        disabled={!writesOn || !dirty || save.isPending}
      >
        Save
      </Button>
    </form>
  );
}

export function LedScreen() {
  const q = useLed();
  const entrance = useEntrance(!!q.data);
  return (
    <Shell title="LED Control" area="led" q={q} backTo="/more">
      {(writesOn) => q.data && <LedForm view={q.data} writesOn={writesOn} entrance={entrance} />}
    </Shell>
  );
}
