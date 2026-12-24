// remain_time is seconds; -1 is Always, and 0 on a device still marked on has run out.
export const priorityText = (p: { enabled: boolean; remainTime: number | null }) =>
  !p.enabled || p.remainTime === 0
    ? "Off"
    : p.remainTime !== null && p.remainTime > 0
      ? `${Math.ceil(p.remainTime / 60)} min left`
      : "Always";
