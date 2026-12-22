// Deco nodes (Location, reboot), LED Control and Reboot Schedule. Bodies and rules:
// docs/protocol/nodes.md and led.md. One gate job per change; the gate decides what may be
// sent, `writable` only tells the screen why before the user tries.

import {
  deviceListResultSchema,
  type DeviceListResult,
} from "../../../shared/schemas/deviceList.ts";
import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import {
  CUSTOM_LOCATION,
  LED_MODES,
  LED_MODE_LABELS,
  MAIN_REBOOT_REASON,
  ledReadSchema,
  rebootScheduleReadSchema,
  type LedMode,
  type LedView,
  type LocationRequest,
  type NodesView,
  type RebootRequest,
  type RebootScheduleView,
  type ScheduleFields,
  type ScheduleSaveRequest,
} from "../../../shared/schemas/nodes.ts";
import { ENABLED_GUARDED } from "../../deco/denylist.ts";
import type { WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import { ledUnverifiedKeys, nicknameProblem } from "../../gate/nodeBody.ts";
import { nodeName } from "../decode.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { preflight, start, writeState, type Deps } from "../lan/common.ts";
import { readMeta, type Reads } from "../reads.ts";

export type { Deps };

// Reboot and Reboot Schedule are also in the guarded tier (the gate decides; this is for the
// screen).
function guardedState(write: "DEVICE_LIST_REBOOT" | "REBOOT_SCHEDULE_SET") {
  const state = writeState(write);
  return state.ok && !ENABLED_GUARDED.has(getEntry(write)!.opcode)
    ? { ok: false, reason: "This write is not enabled yet (guarded, needs an amendment)" }
    : state;
}
type Node = DeviceListResult["device_list"][number];

const nodesOf = (value: unknown) => deviceListResultSchema.parse(value).device_list;
const freshNodes = async (reads: Reads) => {
  reads.invalidate("DEVICE_LIST_GET");
  return nodesOf((await reads.get("DEVICE_LIST_GET")).value);
};
// The M4 omits nothing here; a node with no group_status is treated as not connected.
const connected = (n: Node) => n.group_status === "connected";

// --- Location and reboot ---

export async function loadNodes(reads: Reads): Promise<NodesView> {
  const r = await reads.get("DEVICE_LIST_GET");
  const nodes = nodesOf(r.value)
    .map((n) => ({
      id: n.device_id ?? "",
      name: nodeName(n.nickname, n.custom_nickname) || (n.device_id ?? ""),
      role: n.role === "master" ? ("main" as const) : ("satellite" as const),
      model: n.device_model ?? null,
      firmware: n.software_ver ?? null,
      mac: n.mac ?? null,
      ip: n.ip ?? null,
      online: connected(n),
      location: n.nickname ?? "",
    }))
    .toSorted((a, b) => Number(b.role === "main") - Number(a.role === "main"));
  return {
    ...readMeta([r]),
    nodes,
    writable: writeState("NICKNAME_SET"),
    reboot: guardedState("DEVICE_LIST_REBOOT"),
  };
}

export const nicknameBody = (params: Record<string, string>): WriteBody => ({
  operation: "set",
  params,
});

// The body that puts a node's name back as the Deco reported it.
function nicknameRestore(id: string, snapshot: unknown): WriteBody {
  const node = nodesOf(snapshot).find((n) => n.device_id === id);
  if (!node?.nickname) throw new Error("the node is not in the snapshot");
  return nicknameBody({
    device_id: id,
    nickname: node.nickname,
    ...(node.nickname === CUSTOM_LOCATION && { custom_nickname: node.custom_nickname ?? "" }),
  });
}

// `writeBack` is for the live script: it sends the current name again (no route passes it).
export async function saveLocation(
  deps: Deps,
  req: LocationRequest,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  const off = preflight(deps, "nodes");
  if (off) return off;
  const node = (await freshNodes(deps.reads)).find((n) => n.device_id === req.id);
  if (!node?.nickname) return refuse("invalid", "That Deco is not in the list.", "not_found");
  const custom =
    req.location === CUSTOM_LOCATION ? Buffer.from(req.name, "utf8").toString("base64") : null;
  if (
    !opts.writeBack &&
    node.nickname === req.location &&
    (custom === null || node.custom_nickname === custom)
  ) {
    return refuse("invalid", "The location is already set to that.", "unchanged");
  }
  const body = nicknameBody({
    device_id: req.id,
    nickname: req.location,
    ...(custom !== null && { custom_nickname: custom }),
  });
  // The undo must be a body the gate would send, or a failed change could not be put back.
  let undoProblem: string | null;
  try {
    undoProblem = nicknameProblem(nicknameRestore(req.id, { device_list: [node] }).params);
  } catch {
    undoProblem = "the current name is unknown";
  }
  if (undoProblem) {
    return refuse(
      "conflict",
      "The panel could not put the current location back afterwards. Change it in the Deco app.",
      "no_undo",
    );
  }
  const at = (key: string) => `device_list.[device_id=${req.id}].${key}`;
  const paths = [at("nickname"), ...(custom !== null ? [at("custom_nickname")] : [])];
  return start(
    deps,
    {
      area: "nodes",
      write: "NICKNAME_SET",
      read: "DEVICE_LIST_GET",
      body,
      paths,
      expected: {
        [at("nickname")]: req.location,
        ...(custom !== null && { [at("custom_nickname")]: custom }),
      },
      // A first custom name adds `custom_nickname`, which a preset read lacks.
      allowNewKeys: true,
      expectedPaths: { read: "DEVICE_LIST_GET", values: { [at("nickname")]: node.nickname } },
      restore: (snap) => nicknameRestore(req.id, snap),
    },
    ["DEVICE_LIST_GET"],
  );
}

export const rebootBody = (ids: readonly string[]): WriteBody => ({
  operation: "reboot",
  params: { device_list: ids.map((device_id) => ({ device_id })) },
});

export async function rebootNodes(deps: Deps, req: RebootRequest): Promise<Started> {
  const off = preflight(deps, "reboot");
  if (off) return off;
  const nodes = await freshNodes(deps.reads);
  if (req.ids.some((id) => nodes.find((n) => n.device_id === id)?.role === "master")) {
    return refuse("conflict", MAIN_REBOOT_REASON, "main_deco");
  }
  const up = req.ids.every((id) => nodes.some((n) => n.device_id === id && connected(n)));
  if (!up) {
    return refuse("conflict", "A Deco you chose is not connected. Reload and retry.", "offline");
  }
  return start(
    deps,
    {
      area: "reboot",
      write: "DEVICE_LIST_REBOOT",
      read: "DEVICE_LIST_GET",
      body: rebootBody(req.ids),
      // Nothing changes that could be read back (the gate judges a reboot by the node list).
      paths: [],
      confirm: req.confirm,
    },
    ["DEVICE_LIST_GET", "CLIENT_LIST_GET", "INTERNET_GET"],
  );
}

// --- LED Control ---

const ledModeOf = (v: { enable: boolean; enable_night_mode: boolean }): LedMode =>
  !v.enable ? "off" : v.enable_night_mode ? "scheduled" : "on";

// The full 4-key echo, changed the way the app's three choices need (times as read).
export function ledBody(current: unknown, mode: LedMode): WriteBody {
  const v = ledReadSchema.parse(current);
  return {
    operation: "set",
    params: {
      ...v,
      enable: mode !== "off",
      // Always Off leaves the stored night switch alone.
      enable_night_mode: mode === "off" ? v.enable_night_mode : mode === "scheduled",
    },
  };
}

export async function loadLed(reads: Reads): Promise<LedView> {
  const r = await reads.get("AUTO_LED_GET");
  const v = ledReadSchema.parse(r.value);
  const mode = ledModeOf(v);
  const verified = writeState("AUTO_LED_SET").ok;
  const allowed = Object.fromEntries(
    LED_MODES.map((m) => [
      m,
      m !== mode && verified && ledUnverifiedKeys(ledBody(r.value, m).params, v).length === 0,
    ]),
  ) as Record<LedMode, boolean>;
  return {
    ...readMeta([r]),
    mode,
    timeBegin: v.time_begin,
    timeEnd: v.time_end,
    allowed,
    writable: Object.values(allowed).some(Boolean)
      ? { ok: true, reason: null }
      : { ok: false, reason: NOT_VERIFIED_HINT },
  };
}

export async function saveLed(deps: Deps, mode: LedMode): Promise<Started> {
  const off = preflight(deps, "led");
  if (off) return off;
  deps.reads.invalidate("AUTO_LED_GET");
  const current = (await deps.reads.get("AUTO_LED_GET")).value;
  const v = ledReadSchema.parse(current);
  if (ledModeOf(v) === mode) {
    return refuse("invalid", `LED Status is already ${LED_MODE_LABELS[mode]}.`, "unchanged");
  }
  const body = ledBody(current, mode);
  if (ledUnverifiedKeys(body.params, v).length > 0) {
    return refuse(
      "conflict",
      `${NOT_VERIFIED_HINT}: only switching between Always On and Scheduled Off has been run on this Deco.`,
      "unverified",
    );
  }
  return start(
    deps,
    {
      area: "led",
      write: "AUTO_LED_SET",
      read: "AUTO_LED_GET",
      body,
      // Every key sent is read back.
      paths: ["enable", "enable_night_mode", "time_begin", "time_end"],
      expectedPaths: {
        read: "AUTO_LED_GET",
        values: { enable: v.enable, enable_night_mode: v.enable_night_mode },
      },
      restore: (snap) => ({ operation: "set", params: { ...ledReadSchema.parse(snap) } }),
    },
    ["AUTO_LED_GET"],
  );
}

// --- Reboot Schedule ---

const scheduleOf = (value: unknown): ScheduleFields => {
  const v = rebootScheduleReadSchema.parse(value);
  return { enabled: v.enable, mode: v.setting.mode, day: v.setting.day ?? 0, time: v.setting.time };
};

export async function loadSchedule(reads: Reads): Promise<RebootScheduleView> {
  const r = await reads.get("REBOOT_SCHEDULE_GET");
  return {
    ...readMeta([r]),
    ...scheduleOf(r.value),
    writable: guardedState("REBOOT_SCHEDULE_SET"),
  };
}

const sameSchedule = (a: ScheduleFields, b: ScheduleFields) =>
  a.enabled === b.enabled &&
  a.mode === b.mode &&
  a.time === b.time &&
  (a.mode === "every_day" || a.day === b.day);

// The app's full object (it sends `day` even for every_day). With nothing changed it is the
// read echoed exactly (the disabled write-back: no `day` when the read had none).
export function scheduleBody(current: unknown, next: ScheduleFields): WriteBody {
  const v = rebootScheduleReadSchema.parse(current);
  const { day } = v.setting;
  const writeBack = sameSchedule(scheduleOf(current), next);
  const sentDay = writeBack ? day : next.mode === "every_week" ? next.day : (day ?? 0);
  return {
    operation: "set",
    params: {
      enable: next.enabled,
      setting: {
        mode: next.mode,
        time: next.time,
        ...(sentDay !== undefined && { day: sentDay }),
      },
    },
  };
}

// `writeBack` is for the live script: it sends the current value again (no route passes it).
export async function saveSchedule(
  deps: Deps,
  req: ScheduleSaveRequest,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  const off = preflight(deps, "reboot-schedule");
  if (off) return off;
  deps.reads.invalidate("REBOOT_SCHEDULE_GET");
  const current = (await deps.reads.get("REBOOT_SCHEDULE_GET")).value;
  const before = scheduleOf(current);
  if (sameSchedule(before, req.settings) && !opts.writeBack) {
    return refuse("invalid", "The Reboot Schedule is already set to that.", "unchanged");
  }
  const body = scheduleBody(current, req.settings);
  const paths = [
    "enable",
    "setting.mode",
    "setting.time",
    // The Deco omits `day` in every_day mode: verified only when weekly.
    ...(req.settings.mode === "every_week" ? ["setting.day"] : []),
  ];
  return start(
    deps,
    {
      area: "reboot-schedule",
      write: "REBOOT_SCHEDULE_SET",
      read: "REBOOT_SCHEDULE_GET",
      body,
      paths,
      // Weekly from every_day adds `day` to the read.
      allowNewKeys: true,
      disruptive: true,
      confirm: req.confirm,
      failureNote: "Check the Reboot Schedule in the Deco app: the whole network reboots by it",
    },
    ["REBOOT_SCHEDULE_GET"],
  );
}
