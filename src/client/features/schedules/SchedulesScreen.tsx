import {
  SCHEDULE_ACTIONS,
  SCHEDULE_AREAS,
  type RunStatus,
  type SchedulesView,
  type ScheduleView,
} from "@shared/schemas/schedules";
import {
  Check,
  CircleAlert,
  CircleHelp,
  CircleSlash,
  Clock,
  Equal,
  Info,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemContent, ItemGroup } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { AREA_LABEL, WritesOffNote } from "@/components/WritesOffNote";
import { useBlocked } from "@/features/clients/useClientActions";
import { ConfirmDialog } from "@/features/clients/dialogs";
import { Card, SectionLabel } from "@/features/ipv6/rows";
import { useClients } from "@/hooks/useNetwork";
import { formatZoned } from "@/lib/format";
import { ScheduleDialog, type DeviceChoice } from "./ScheduleDialog";
import { actionText, whenText } from "./text";
import {
  useDeleteSchedule,
  useSaveSchedule,
  useSchedules,
  useToggleSchedule,
} from "./useSchedules";

const STATUS: Record<RunStatus, { text: string; icon: LucideIcon; tone: string }> = {
  pending: { text: "Waiting", icon: Clock, tone: "text-ink-muted" },
  sending: { text: "Sending", icon: Clock, tone: "text-ink-muted" },
  done: { text: "Done", icon: Check, tone: "text-ok" },
  already_so: { text: "Already so", icon: Equal, tone: "text-ok" },
  skipped: { text: "Skipped", icon: CircleSlash, tone: "text-warn" },
  missed: { text: "Missed", icon: CircleSlash, tone: "text-warn" },
  failed: { text: "Failed", icon: CircleAlert, tone: "text-danger" },
  unknown: { text: "Outcome unknown", icon: CircleHelp, tone: "text-warn" },
};

function RunStatusText({ status }: { status: RunStatus }) {
  const { text, icon: Icon, tone } = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1 align-bottom font-medium ${tone}`}>
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {text}
    </span>
  );
}

function nextText(s: ScheduleView, held: boolean): string {
  if (s.pausedReason) return s.pausedReason;
  if (!s.enabled || s.nextRunAt === null) return "Off";
  if (held) return "Not run on your Deco yet: it will be skipped.";
  if (!s.areaOn) {
    return `Writes for ${AREA_LABEL[SCHEDULE_AREAS[s.action]]} are off: it will be skipped.`;
  }
  return `Next: ${formatZoned(s.nextRunAt, s.zone)}`;
}

export function SchedulesList(p: {
  view: SchedulesView;
  pending: boolean;
  onAdd: () => void;
  onEdit: (s: ScheduleView) => void;
  onToggle: (s: ScheduleView, enabled: boolean) => void;
  onDeleteBroken: (id: number) => void;
}) {
  const { view } = p;
  const off = (["wifi", "clients"] as const).filter((a) => !view.areas[a]);
  return (
    <div className="flex flex-col gap-3">
      <p className="px-1 text-[13px] text-ink-muted">
        The panel sends these, not the Deco, so it must be running at the time. A run more than{" "}
        {view.graceMinutes} minutes late is not sent. Times are in the panel host&apos;s zone,{" "}
        {view.zone}.
      </p>
      {view.held.length > 0 && (
        <Alert role="note" className="rounded-xl border-0 bg-brand-tonal text-brand-ink">
          <Info aria-hidden />
          <AlertTitle>
            {view.held.length === SCHEDULE_ACTIONS.length
              ? "Schedules don't run on your Deco yet"
              : "Some schedules don't run on your Deco yet"}
          </AlertTitle>
          <AlertDescription className="text-[13px] text-brand-ink/80">
            Sending changes with nobody watching is not approved and checked for it yet. Nothing is
            sent; you can still switch schedules off or delete them.
          </AlertDescription>
        </Alert>
      )}
      {off.map((a) => (
        <WritesOffNote key={a} area={a} show />
      ))}
      <Card>
        {view.schedules.length === 0 && view.broken.length === 0 && (
          <Empty>
            <EmptyDescription>
              No schedules. Turn the Guest Network off at night, or block a device at a set time.
            </EmptyDescription>
          </Empty>
        )}
        {view.schedules.map((s) => {
          const name = actionText(s.action, s.targetName);
          return (
            <Item key={s.id} size="row" className="flex-nowrap items-start gap-3">
              <ItemContent className="min-w-0 gap-0">
                <Button
                  variant="link"
                  aria-label={`Edit ${name}, ${whenText(s.days, s.time, s.zone)}`}
                  onClick={() => p.onEdit(s)}
                  className="h-auto min-h-11 flex-col items-start gap-0 p-0 text-left whitespace-normal text-ink hover:no-underline"
                >
                  <span className="text-base font-medium break-words">{name}</span>
                  <span className="text-sm font-normal text-ink-muted">
                    {whenText(s.days, s.time, s.zone)}
                  </span>
                </Button>
                <p className="text-[13px] text-ink-muted tabular-nums">
                  {nextText(s, view.held.includes(s.action))}
                </p>
                <p className="min-h-5 text-[13px] text-ink-muted tabular-nums">
                  {s.lastRun ? (
                    <>
                      Last: <RunStatusText status={s.lastRun.status} />,{" "}
                      {formatZoned(s.lastRun.dueAt, s.zone)}
                    </>
                  ) : (
                    "Not run yet"
                  )}
                </p>
              </ItemContent>
              <Switch
                size="lg"
                className="mt-2 data-unchecked:bg-ink-muted/40"
                checked={s.enabled}
                disabled={p.pending || (!s.enabled && view.held.includes(s.action))}
                onCheckedChange={(v) => p.onToggle(s, v)}
                aria-label={`${name} schedule`}
              />
            </Item>
          );
        })}
        {view.broken.map((b) => (
          <Item key={b.id} size="row" className="flex-nowrap gap-3">
            <ItemContent className="min-w-0 gap-0">
              <p className="text-base font-medium">Unreadable schedule</p>
              <p className="text-[13px] text-ink-muted">{b.reason}</p>
            </ItemContent>
            <Button
              variant="secondary"
              size="pill"
              aria-label="Delete unreadable schedule"
              onClick={() => p.onDeleteBroken(b.id)}
            >
              Delete
            </Button>
          </Item>
        ))}
      </Card>
      <Button
        size="pill"
        className="w-full sm:w-auto sm:self-start"
        disabled={
          view.schedules.length >= view.max ||
          SCHEDULE_ACTIONS.every((a) => !view.areas[SCHEDULE_AREAS[a]] || view.held.includes(a))
        }
        onClick={p.onAdd}
      >
        Add a schedule
      </Button>
      {view.runs.length > 0 && (
        <section aria-label="Recent runs" className="flex flex-col gap-2">
          <SectionLabel>Recent runs</SectionLabel>
          <Card>
            {view.runs.map((r) => (
              <Item key={r.id} size="row">
                <ItemContent className="min-w-0 gap-0">
                  <p className="text-sm break-words">{actionText(r.action, r.targetName)}</p>
                  <p className="text-[13px] text-ink-muted tabular-nums">
                    <RunStatusText status={r.status} />, {formatZoned(r.dueAt, view.zone)}
                  </p>
                  {r.detail && <p className="text-[13px] text-ink-muted">{r.detail}</p>}
                </ItemContent>
              </Item>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}

// Listed and blocked clients together: either may be picked for block or unblock.
function useDeviceChoices(): { devices: DeviceChoice[]; meKnown: boolean } {
  const clients = useClients().data?.clients ?? [];
  const blocked = useBlocked().data?.clients ?? [];
  const all = new Map<string, string>();
  for (const c of blocked)
    all.set(c.mac, `${c.meta?.alias || c.name || "Unknown device"} (blocked)`);
  for (const c of clients) {
    // The device in use is never blocked, so it is not offered.
    if (!c.isMe) all.set(c.mac, c.name || "Unknown device");
  }
  const devices = [...all]
    .map(([mac, name]) => ({ mac, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { devices, meKnown: clients.some((c) => c.isMe) };
}

export function SchedulesScreen() {
  const q = useSchedules();
  const { devices, meKnown } = useDeviceChoices();
  const save = useSaveSchedule();
  const toggle = useToggleSchedule();
  const remove = useDeleteSchedule();
  // undefined: no dialog. null: a new schedule.
  const [editing, setEditing] = useState<ScheduleView | null | undefined>(undefined);
  const [deleting, setDeleting] = useState<ScheduleView | null>(null);

  return (
    <div className="max-w-160">
      <SubPageBar title="Schedules" />
      {q.isPending ? (
        <ItemGroup
          className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface"
          aria-busy="true"
        >
          {[0, 1, 2].map((i) => (
            <Item key={i} size="row">
              <Skeleton className="h-21 w-full" />
            </Item>
          ))}
        </ItemGroup>
      ) : q.data ? (
        <>
          <SchedulesList
            view={q.data}
            pending={toggle.isPending}
            onAdd={() => setEditing(null)}
            onEdit={setEditing}
            onToggle={(s, enabled) => toggle.mutate({ id: s.id, enabled })}
            onDeleteBroken={(id) => remove.mutate(id)}
          />
          <ScheduleDialog
            schedule={editing}
            zone={q.data.zone}
            areas={q.data.areas}
            held={q.data.held}
            devices={devices}
            meKnown={meKnown}
            pending={save.isPending}
            onClose={() => setEditing(undefined)}
            onSubmit={(body) =>
              save.mutate(
                { id: editing?.id ?? null, body },
                // A refusal keeps the dialog open with what was typed.
                { onSuccess: () => setEditing(undefined) },
              )
            }
            onDelete={
              editing
                ? () => {
                    setDeleting(editing);
                    setEditing(undefined);
                  }
                : undefined
            }
          />
          <ConfirmDialog
            open={deleting !== null}
            onOpenChange={(o) => !o && setDeleting(null)}
            title="Delete this schedule?"
            description={
              deleting
                ? `"${actionText(deleting.action, deleting.targetName)}" will not be sent again. What it already changed stays as it is.`
                : ""
            }
            confirmLabel="Delete"
            danger
            pending={remove.isPending}
            onConfirm={() => {
              if (deleting) remove.mutate(deleting.id);
              setDeleting(null);
            }}
          />
        </>
      ) : (
        <Unavailable error={q.error} />
      )}
    </div>
  );
}
