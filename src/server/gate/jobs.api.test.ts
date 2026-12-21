import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { auditListSchema, jobViewSchema } from "../../shared/schemas/jobs.ts";
import { createApp } from "../app.ts";
import { makeTempDb } from "../db/testDb.ts";
import { authed, login, panelEnv } from "../testing/panel.ts";
import { writeAudit } from "./audit.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { GateRefusedError } from "./policy.ts";

let t: ReturnType<typeof makeTempDb>;
beforeAll(() => {
  t = makeTempDb();
});
afterAll(() => t.cleanup());

async function loggedIn() {
  const app = createApp(await panelEnv(), { db: t.db });
  return authed(app, await login(app));
}

describe("GET /api/jobs/:id and /api/audit", () => {
  it("refuse a request without a panel login", async () => {
    const app = createApp(await panelEnv(), { db: t.db });
    expect((await app.request("/api/jobs/1")).status).toBe(401);
    expect((await app.request("/api/audit")).status).toBe(401);
  });

  it("serves a job's state without its request or restore bodies", async () => {
    const id = writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: 0x401b,
      disruptive: false,
      requestJson: JSON.stringify({ operation: "set", params: { psk: "topsecret" } }),
      pathsJson: JSON.stringify(["enable"]),
      createdAt: 1,
      updatedAt: 1,
    });
    writeJobsRepo.update(t.db, id, { state: "router_busy", busyUntil: 99 }, 2);
    const app = await loggedIn();
    const res = await app(`/api/jobs/${id}`);
    const text = await res.text();
    expect(jobViewSchema.parse(JSON.parse(text))).toMatchObject({
      id,
      state: "router_busy",
      busyUntil: 99,
      paths: ["enable"],
    });
    expect(text).not.toContain("topsecret");
    expect((await app("/api/jobs/9999")).status).toBe(404);
    expect((await app("/api/jobs/abc")).status).toBe(404);
  });

  it("lists audit rows newest first with secrets masked, and pages", async () => {
    const [job] = [
      writeJobsRepo.create(t.db, {
        area: "led",
        name: "AUTO_LED_SET",
        opcode: 0x401b,
        disruptive: false,
        requestJson: "{}",
        createdAt: 1,
        updatedAt: 1,
      }),
    ];
    for (const n of [1, 2, 3]) {
      writeAudit(t.db, {
        jobId: job!,
        opcode: 0x401b,
        before: { enable: true, "wifi.password": "hunter2" },
        after: { enable: false },
        result: `r${n}`,
        at: n,
      });
    }
    const app = await loggedIn();
    const res = await app("/api/audit?limit=2");
    const text = await res.text();
    const body = auditListSchema.parse(JSON.parse(text));
    expect(body.rows.map((r) => r.result)).toEqual(["r3", "r2"]);
    expect(body.rows[0]).toMatchObject({ area: "led", name: "AUTO_LED_SET" });
    expect(text).not.toContain("hunter2");
    const next = auditListSchema.parse(
      await (await app(`/api/audit?before=${body.rows[1]!.id}`)).json(),
    );
    expect(next.rows.map((r) => r.result)).toEqual(["r1"]);
  });
});

describe("POST /api/jobs/:id/keep and /revert", () => {
  it("needs a login, reaches the gate, and serves the rollback view", async () => {
    const calls: string[] = [];
    const gate = {
      keepChanges: async (id: number) => (calls.push(`keep ${id}`), writeJobsRepo.get(t.db, id)),
      revertChanges: async () => undefined,
      writesStopped: () => undefined,
      clearWritesStopped: () => undefined,
    };
    const id = writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: 0x401b,
      disruptive: false,
      requestJson: "{}",
      createdAt: 1,
      updatedAt: 1,
    });
    writeJobsRepo.update(
      t.db,
      id,
      { state: "done", rollbackState: "pending", rollbackDeadline: 500 },
      2,
    );
    const env = await panelEnv();
    const app = createApp(env, { db: t.db, gate });
    expect([401, 403]).toContain(
      (await app.request(`/api/jobs/${id}/keep`, { method: "POST" })).status,
    );
    const a = authed(app, await login(app));
    const view = jobViewSchema.parse(await (await a(`/api/jobs/${id}`)).json());
    expect(view.rollback).toMatchObject({ state: "pending", deadline: 500, check: null });
    expect((await a(`/api/jobs/${id}/keep`, { method: "POST" })).status).toBe(200);
    expect(calls).toEqual([`keep ${id}`]);
    // revert answers 409 when the change is no longer waiting
    expect((await a(`/api/jobs/${id}/revert`, { method: "POST" })).status).toBe(409);
    expect((await a(`/api/jobs/9999/keep`, { method: "POST" })).status).toBe(404);
  });

  it("answers 409 with the reason when the gate refuses Keep (the check has not passed)", async () => {
    const gate = {
      keepChanges: async () => {
        throw new GateRefusedError("check_not_passed", "the connectivity check fails: Revert");
      },
      revertChanges: async () => undefined,
      writesStopped: () => undefined,
      clearWritesStopped: () => undefined,
    };
    const app = createApp(await panelEnv(), { db: t.db, gate });
    const a = authed(app, await login(app));
    const res = await a(`/api/jobs/1/keep`, { method: "POST" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "check_not_passed" });
  });
});
