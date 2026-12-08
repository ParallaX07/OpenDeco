import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { auditListSchema, jobViewSchema } from "../../shared/schemas/jobs.ts";
import { createApp } from "../app.ts";
import { makeTempDb } from "../db/testDb.ts";
import { authed, login, panelEnv } from "../testing/panel.ts";
import { writeAudit } from "./audit.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";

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
