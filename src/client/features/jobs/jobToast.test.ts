import { PRIORITY_RESTORED_SHORT } from "@shared/schemas/clients";
import type { WriteJobState } from "@shared/schemas/jobs";
import { QOS_KEPT_OFF } from "@shared/schemas/qos";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { makeJob } from "@/test/fixtures";
import { REGISTRY } from "../../../server/deco/registry";
import { jobText, jobToastId, showJobToast, WRITE_LABEL } from "./jobToast";

vi.mock("sonner", () => ({
  toast: { loading: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

beforeEach(() => vi.clearAllMocks());

describe("jobText", () => {
  it("names every write the gate can send", () => {
    const writes = REGISTRY.filter(
      (e) => e.kind === "write" && e.grade !== "absent" && e.grade !== "rejected",
    );
    expect(writes.length).toBeGreaterThan(30);
    expect(writes.map((e) => e.name).filter((n) => !WRITE_LABEL[n])).toEqual([]);
  });

  it.each<[WriteJobState, string]>([
    ["queued", "waiting for its turn"],
    ["snapshotting", "saving the current settings"],
    ["sending", "sending"],
    ["verifying", "verifying"],
    ["done", "done"],
    ["restored", "restored the previous value"],
  ])("describes %s", (state, text) => {
    expect(jobText(makeJob({ state }), null)).toContain(text);
  });

  it("says when a High Priority undo gave back one hour only", () => {
    const job = makeJob({
      name: "CLIENT_LIST_SET",
      state: "restored",
      error: `${PRIORITY_RESTORED_SHORT} (read-back did not match)`,
    });
    expect(jobText(job, null)).toBe(`Client settings: ${PRIORITY_RESTORED_SHORT}`);
  });

  it("router busy shows the live countdown", () => {
    expect(jobText(makeJob({ state: "router_busy" }), 12)).toContain("retrying in 12 s");
  });

  it("names the write for people, not by its registry name", () => {
    expect(jobText(makeJob({ name: "CLIENT_LIST_BLOCK", state: "done" }), null)).toBe(
      "Block device: done",
    );
  });

  it("failed shows the reason", () => {
    const job = makeJob({ state: "failed", error: "read-back did not match" });
    expect(jobText(job, null)).toContain("failed, read-back did not match");
  });
});

describe("showJobToast", () => {
  it("updates one toast per job in place, by id", () => {
    const job = makeJob({ state: "sending" });
    showJobToast(job, null, () => {});
    showJobToast({ ...job, state: "verifying" }, null, () => {});
    const ids = vi.mocked(toast.loading).mock.calls.map((c) => c[1]?.id);
    expect(ids).toEqual([jobToastId(job), jobToastId(job)]);
  });

  it("in flight cannot be swiped away; done auto-closes", () => {
    showJobToast(makeJob({ state: "router_busy" }), 3, () => {});
    expect(vi.mocked(toast.loading).mock.calls[0]![1]).toMatchObject({
      duration: Infinity,
      dismissible: false,
    });
    showJobToast(makeJob({ state: "done" }), null, () => {});
    expect(vi.mocked(toast.success).mock.calls[0]![1]?.duration).not.toBe(Infinity);
  });

  it("failed stays until closed, and closing clears the job", () => {
    const onClose = vi.fn();
    showJobToast(makeJob({ state: "failed", error: "x" }), null, onClose);
    const opts = vi.mocked(toast.error).mock.calls[0]![1]!;
    expect(opts).toMatchObject({ duration: Infinity, closeButton: true });
    opts.onDismiss?.({} as never);
    expect(onClose).toHaveBeenCalled();
  });

  it("says QoS stays off when its undo was deliberately not sent", () => {
    const rollback = {
      state: "revert_failed" as const,
      deadline: null,
      reason: "timeout" as const,
      restoreJobId: null,
      keepNotBefore: null,
      check: null,
      revertConfirm: null,
    };
    const error = `the revert was not sent: undoing this would turn QoS back on: ${QOS_KEPT_OFF}`;
    showJobToast(makeJob({ state: "done", error, rollback }), null, () => {});
    expect(vi.mocked(toast.error).mock.calls[0]![0]).toMatch(
      /: QoS stays off; writes are stopped until you clear the stop$/,
    );
  });

  it("a pending rollback shows the check, the countdown and Keep Changes / Revert", () => {
    const keep = vi.fn();
    const revert = vi.fn();
    const job = makeJob({
      state: "done",
      rollback: {
        state: "pending",
        deadline: 1,
        reason: null,
        restoreJobId: null,
        keepNotBefore: null,
        revertConfirm: null,
        check: {
          checkedAt: 1,
          ok: true,
          steps: [{ step: "dns", status: "pass", detail: "example.com resolves" }],
        },
      },
    });
    showJobToast(job, 42, () => {}, { keep, revert });
    const [text, opts] = vi.mocked(toast.warning).mock.calls[0]!;
    expect(text).toContain("Reverting in 42 s");
    // sonner drops a cancel click on a toast that is not dismissible: Revert would do nothing
    expect(opts).toMatchObject({ duration: Infinity, description: "DNS ok", dismissible: true });
    (opts!.action as { label: string; onClick: () => void }).onClick();
    (opts!.cancel as { label: string; onClick: () => void }).onClick();
    expect(keep).toHaveBeenCalled();
    expect(revert).toHaveBeenCalled();
  });

  it("before the countdown starts it says it waits for the Deco", () => {
    const job = makeJob({
      state: "done",
      rollback: {
        state: "pending",
        deadline: null,
        reason: null,
        restoreJobId: null,
        keepNotBefore: null,
        check: null,
        revertConfirm: null,
      },
    });
    showJobToast(job, null, () => {});
    expect(vi.mocked(toast.warning).mock.calls[0]![0]).toContain("Waiting for the Deco");
  });

  it("does not promise a revert that no timer will send", () => {
    const job = makeJob({
      state: "done",
      rollback: {
        state: "pending",
        deadline: Date.now() + 90_000,
        reason: null,
        restoreJobId: null,
        keepNotBefore: null,
        check: null,
        revertConfirm: null,
        noAutoRevert: true,
      },
    });
    showJobToast(job, 90, () => {});
    expect(vi.mocked(toast.warning).mock.calls[0]![0]).toContain("stays as it is");
  });

  it("a LAN change the Deco may still be applying shows the countdown, not Keep Changes", () => {
    const job = makeJob({
      state: "done",
      rollback: {
        state: "pending",
        deadline: Date.now() + 200_000,
        reason: null,
        restoreJobId: null,
        keepNotBefore: Date.now() + 60_000,
        check: null,
        revertConfirm: null,
      },
    });
    showJobToast(job, 200, () => {}, { keep: vi.fn(), revert: vi.fn() });
    const opts = vi.mocked(toast.warning).mock.calls[0]![1]!;
    expect(opts.action).toBeUndefined();
    expect(opts.cancel).toBeDefined();
    expect(opts.description).toMatch(/Keep opens in \d+ s/);
  });
});
