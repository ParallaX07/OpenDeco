import { afterAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { auditListSchema } from "../shared/schemas/jobs.ts";
import { statusSchema } from "../shared/schemas/status.ts";
import { createApp } from "./app.ts";
import { makeTempDb } from "./db/testDb.ts";
import { limits } from "./limits.ts";
import { policyRepo } from "./gate/policy.ts";
import { loginLockRepo } from "./repos/loginLockRepo.ts";
import { writeJobsRepo } from "./repos/writeJobsRepo.ts";
import {
  authed,
  DECO_EMAIL,
  DECO_PASSWORD,
  login,
  PANEL_PASSWORD,
  panelEnv,
  SESSION_SECRET,
  stopWrites,
  stubGate,
  stubSession,
} from "./testing/panel.ts";
import type { SessionControl } from "./controlRoutes.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
beforeEach(() => {
  t.db.$client.exec(
    "DELETE FROM audit_log; DELETE FROM write_jobs; DELETE FROM app_settings; DELETE FROM login_lock;",
  );
});

async function mk(session: SessionControl = stubSession(), extra: Record<string, string> = {}) {
  const app = createApp(await panelEnv(extra), { db: t.db, session, gate: stubGate(t.db) });
  return authed(app, await login(app));
}

const newJob = (mode: "fake" | "live", state: "queued" | "done" | "verifying") => {
  const id = writeJobsRepo.create(t.db, {
    area: "led",
    name: "AUTO_LED_SET",
    opcode: 0x401b,
    disruptive: false,
    requestJson: "{}",
    mode,
    createdAt: 1,
    updatedAt: 1,
  });
  writeJobsRepo.update(t.db, id, { state }, 2);
  return id;
};

const audit = async (api: Awaited<ReturnType<typeof mk>>) =>
  auditListSchema.parse(await (await api("/api/audit")).json()).rows;

describe("GET /api/status", () => {
  it("has the banner shape and no secrets", async () => {
    stopWrites(t.db, { reason: "verify failed", jobId: 7, at: 5 });
    const mine = newJob("fake", "verifying");
    newJob("fake", "done");
    const api = await mk(undefined, { DECO_WRITES: "led" });
    const res = await api("/api/status");
    const text = await res.text();
    const body = statusSchema.parse(JSON.parse(text));
    expect(body).toMatchObject({
      deco: { state: "connected", firmware: "1.8.2", pinnedFingerprint: "SHA256:pinned" },
      decoMode: "fake",
      writes: ["led"],
      writesStopped: { reason: "verify failed", jobId: 7, at: 5 },
      activeJobId: mine,
      staleJobs: { count: 0, ids: [] },
    });
    for (const secret of [DECO_PASSWORD, DECO_EMAIL, SESSION_SECRET, PANEL_PASSWORD, "scrypt"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("names a change waiting for Keep or Revert, so a reloaded page can still answer it", async () => {
    const api = await mk();
    const active = async () =>
      statusSchema.parse(await (await api("/api/status")).json()).activeJobId;
    const other = newJob("live", "done");
    const waiting = newJob("fake", "done");
    for (const id of [other, waiting]) {
      writeJobsRepo.update(t.db, id, { rollbackState: "pending" }, 3);
    }
    expect(await active()).toBe(waiting);
    // What is being sent now comes first.
    const sending = newJob("fake", "verifying");
    expect(await active()).toBe(sending);
    writeJobsRepo.update(t.db, sending, { state: "done" }, 4);
    writeJobsRepo.update(t.db, waiting, { rollbackState: "kept" }, 5);
    expect(await active()).toBeNull();
  });

  it("surfaces in-flight jobs of the other DECO_MODE, not as the active job", async () => {
    const stale = newJob("live", "queued");
    const api = await mk();
    const body = statusSchema.parse(await (await api("/api/status")).json());
    expect(body.staleJobs).toEqual({ count: 1, ids: [stale] });
    expect(body.activeJobId).toBeNull();
    expect(body.writesStopped).toBeNull();
  });
});

describe("session controls", () => {
  it("release, resume and accept-host-key call the session", async () => {
    const calls: string[] = [];
    const api = await mk(
      stubSession({
        releaseForApp: async () => void calls.push("release"),
        resume: () => void calls.push("resume"),
        acceptHostKey: (fp) => {
          if (fp !== "SHA256:new")
            throw new Error("that is not the host key waiting to be accepted");
          calls.push(`accept ${fp}`);
        },
      }),
    );
    expect((await api("/api/session/release", { method: "POST" })).status).toBe(200);
    expect((await api("/api/session/resume", { method: "POST" })).status).toBe(200);
    const bad = await api("/api/session/accept-host-key", {
      method: "POST",
      body: { fingerprint: "SHA256:x" },
    });
    expect(bad.status).toBe(400);
    expect((await api("/api/session/accept-host-key", { method: "POST", body: {} })).status).toBe(
      400,
    );
    const good = await api("/api/session/accept-host-key", {
      method: "POST",
      body: { fingerprint: "SHA256:new" },
    });
    expect(good.status).toBe(200);
    expect(calls).toEqual(["release", "resume", "accept SHA256:new"]);
  });

  const unlock = (api: Awaited<ReturnType<typeof mk>>, body: unknown) =>
    api("/api/session/unlock-login", { method: "POST", body });
  const OLD = 1; // a lock from long ago

  it("unlock-login keeps the lock on a wrong password, clears it and audits on the right one", async () => {
    loginLockRepo.set(t.db, "rejected", OLD);
    const api = await mk();
    const wrong = await unlock(api, { password: "nope", confirmedInApp: true });
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(await wrong.json())).toContain("DECO_PASSWORD");
    expect(loginLockRepo.get(t.db).locked).toBe(true);
    expect(await audit(api)).toHaveLength(0);

    const right = await unlock(api, { password: DECO_PASSWORD, confirmedInApp: true });
    expect(right.status).toBe(200);
    expect(loginLockRepo.get(t.db).locked).toBe(false);
    const rows = await audit(api);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.result).toContain("login lock");
    expect(rows[0]!.result).toContain("rejected");
    expect(JSON.stringify(rows)).not.toContain(DECO_PASSWORD);
  });

  it("unlock-login needs confirmedInApp", async () => {
    loginLockRepo.set(t.db, "rejected", OLD);
    const api = await mk();
    expect((await unlock(api, { password: DECO_PASSWORD })).status).toBe(400);
    expect((await unlock(api, { password: DECO_PASSWORD, confirmedInApp: false })).status).toBe(
      400,
    );
    expect(loginLockRepo.get(t.db).locked).toBe(true);
  });

  it("unlock-login refuses before the minimum wait, with retryAt", async () => {
    const lockedAt = Date.now() - 60_000;
    loginLockRepo.set(t.db, "rejected", lockedAt);
    const api = await mk();
    const res = await unlock(api, { password: DECO_PASSWORD, confirmedInApp: true });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { retryAt: number }).retryAt).toBe(
      lockedAt + limits.loginUnlockMinWaitMs,
    );
    expect(loginLockRepo.get(t.db).locked).toBe(true);
  });

  it("unlock-login answers 409 when no lock is set", async () => {
    const api = await mk();
    expect((await unlock(api, { password: "nope", confirmedInApp: true })).status).toBe(409);
  });

  it("unlock-login stops accepting guesses after repeated wrong passwords", async () => {
    loginLockRepo.set(t.db, "rejected", OLD);
    const api = await mk();
    for (let i = 0; i < limits.unlockMaxFailures; i++) {
      expect((await unlock(api, { password: "nope", confirmedInApp: true })).status).toBe(400);
    }
    const res = await unlock(api, { password: DECO_PASSWORD, confirmedInApp: true });
    expect(res.status).toBe(429);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
  });

  it("unlock-login refuses when DECO_PASSWORD is not configured", async () => {
    loginLockRepo.set(t.db, "rejected", OLD);
    const app = createApp(
      { ...(await panelEnv()), DECO_PASSWORD: undefined },
      { db: t.db, session: stubSession(), gate: stubGate(t.db) },
    );
    const api = authed(app, await login(app));
    const res = await unlock(api, { password: "x", confirmedInApp: true });
    expect(res.status).toBe(400);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
  });

  it("resume answers 409 while the Deco app holds the session", async () => {
    const calls: string[] = [];
    const held = stubSession({
      status: () => ({ ...stubSession().status(), state: "app_holds_session" }),
      resume: () => void calls.push("resume"),
    });
    const api = await mk(held);
    expect((await api("/api/session/resume", { method: "POST" })).status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("accept-host-key answers 409 while a LAN IP change waits for Keep Changes or Revert", async () => {
    const calls: string[] = [];
    const api = await mk(stubSession({ acceptHostKey: () => void calls.push("accept") }));
    const id = writeJobsRepo.create(t.db, {
      area: "lan",
      name: "LAN_IP_SET",
      opcode: 0x4212,
      disruptive: true,
      requestJson: "{}",
      mode: "fake",
      createdAt: 1,
      updatedAt: 1,
    });
    writeJobsRepo.update(t.db, id, { state: "done", rollbackState: "pending" }, 2);
    const res = await api("/api/session/accept-host-key", {
      method: "POST",
      body: { fingerprint: "SHA256:new" },
    });
    expect(res.status).toBe(409);
    expect(calls).toEqual([]);
    writeJobsRepo.update(t.db, id, { rollbackState: "kept" }, 3);
    expect(
      (
        await api("/api/session/accept-host-key", {
          method: "POST",
          body: { fingerprint: "SHA256:new" },
        })
      ).status,
    ).toBe(200);
  });

  it("release and accept-host-key answer 409 while a write of this mode is in flight", async () => {
    const calls: string[] = [];
    const api = await mk(
      stubSession({
        releaseForApp: async () => void calls.push("release"),
        acceptHostKey: () => void calls.push("accept"),
      }),
    );
    newJob("live", "verifying"); // other mode: does not block
    const mine = newJob("fake", "verifying");
    expect((await api("/api/session/release", { method: "POST" })).status).toBe(409);
    expect(
      (
        await api("/api/session/accept-host-key", {
          method: "POST",
          body: { fingerprint: "SHA256:new" },
        })
      ).status,
    ).toBe(409);
    expect(calls).toEqual([]);
    writeJobsRepo.update(t.db, mine, { state: "done" }, 3);
    expect((await api("/api/session/release", { method: "POST" })).status).toBe(200);
  });
});

describe("release while a revert is owed", () => {
  const release = async (gate = stubGate(t.db)) => {
    const calls: string[] = [];
    const app = createApp(await panelEnv(), {
      db: t.db,
      session: stubSession({ releaseForApp: async () => void calls.push("release") }),
      gate,
    });
    const res = await authed(app, await login(app))("/api/session/release", { method: "POST" });
    return { status: res.status, body: (await res.json()) as { error?: string }, calls };
  };

  it("answers 409 while a change waits for Keep Changes or Revert", async () => {
    const id = newJob("fake", "done");
    writeJobsRepo.update(t.db, id, { rollbackState: "pending" }, 3);
    const r = await release();
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Keep or Revert it, or wait/);
    expect(r.calls).toEqual([]);
    writeJobsRepo.update(t.db, id, { rollbackState: "kept" }, 4);
    expect((await release()).status).toBe(200);
  });

  it("answers 409 while an undo is running or being checked", async () => {
    const r = await release({ ...stubGate(t.db), undoing: () => true });
    expect(r.status).toBe(409);
    expect(r.calls).toEqual([]);
  });
});

describe("POST /api/gate/clear-writes-stopped", () => {
  it("refuses a mismatched job id and clears a matching one with an audit row", async () => {
    const jobId = newJob("fake", "done");
    stopWrites(t.db, { reason: "restore failed", jobId, at: 5 });
    const api = await mk();
    const stale = await api("/api/gate/clear-writes-stopped", {
      method: "POST",
      body: { jobId: jobId + 1, confirm: "clear" },
    });
    expect(stale.status).toBe(409);
    expect(policyRepo.stopped(t.db)).toBeDefined();
    expect(await audit(api)).toHaveLength(0);

    const noWord = await api("/api/gate/clear-writes-stopped", {
      method: "POST",
      body: { jobId },
    });
    expect(noWord.status).toBe(400);
    expect(policyRepo.stopped(t.db)).toBeDefined();

    const ok = await api("/api/gate/clear-writes-stopped", {
      method: "POST",
      body: { jobId, confirm: "clear" },
    });
    expect(ok.status).toBe(200);
    expect(policyRepo.stopped(t.db)).toBeUndefined();
    const rows = await audit(api);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      jobId,
      result: `panel: cleared writes-stopped for job ${jobId}`,
    });

    const again = await api("/api/gate/clear-writes-stopped", {
      method: "POST",
      body: { jobId, confirm: "clear" },
    });
    expect(again.status).toBe(409);
  });

  it("still clears when the stopping job row was swept", async () => {
    stopWrites(t.db, { reason: "x", jobId: 999, at: 5 });
    const api = await mk();
    expect(
      (
        await api("/api/gate/clear-writes-stopped", {
          method: "POST",
          body: { jobId: 999, confirm: "clear" },
        })
      ).status,
    ).toBe(200);
    expect((await audit(api))[0]!.jobId).toBeNull();
  });
});
