// drizzle/0013: saved WIRELESS_SET jobs lose their Wi-Fi passwords; nothing else moves.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vite-plus/test";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { MIGRATIONS_DIR, makeTempDb } from "./testDb.ts";

let t: ReturnType<typeof makeTempDb>;
afterEach(() => t.cleanup());

const net = (password?: string) => ({
  enable: true,
  ssid: "bmFtZQ==",
  ...(password === undefined ? {} : { password }),
});
const params = (pw?: string) => ({
  band2_4: { host: net(pw), guest: net(pw), iot: net(pw) },
  band5_1: { host: net(pw), guest: net(pw), iot: net(pw) },
});
const body = (pw?: string) => ({ operation: "set", params: params(pw) });
const expected = (pw?: string) => ({
  "band2_4.host.ssid": "bmFtZQ==",
  "band5_1.iot.enable": true,
  ...(pw === undefined
    ? {}
    : { "band2_4.host.password": pw, "band5_1.guest.password": pw, "band5_1.iot.password": pw }),
});
const row = (pw?: string) => ({
  requestJson: JSON.stringify(body(pw)),
  leadJson: JSON.stringify([body(pw)]),
  expectedJson: JSON.stringify(expected(pw)),
  restoreJson: JSON.stringify({ body: body(pw), lead: [body(pw)] }),
});

it("strips passwords from finished WIRELESS_SET jobs only", () => {
  t = makeTempDb();
  const add = (name: string, state: "done" | "failed" | "sending", pending = false) => {
    const id = writeJobsRepo.createIfIdle(
      t.db,
      {
        area: "wifi",
        name,
        opcode: 0x4008,
        disruptive: true,
        mode: "fake",
        readName: "WIRELESS_GET",
        pathsJson: "[]",
        ...row("secret-pass-1"),
        createdAt: 1,
        updatedAt: 1,
      },
      new Set(),
    )!;
    writeJobsRepo.update(t.db, id, { state, ...(pending && { rollbackState: "pending" }) }, 2);
    return id;
  };
  const done = add("WIRELESS_SET", "done");
  const failed = add("WIRELESS_SET", "failed");
  const other = add("IPV4_SET", "done");
  const pending = add("WIRELESS_SET", "done", true);
  const running = add("WIRELESS_SET", "sending");

  const sql = readFileSync(join(MIGRATIONS_DIR, "0013_scrub_write_job_passwords.sql"), "utf8");
  for (const statement of sql.split("--> statement-breakpoint")) t.db.$client.exec(statement);

  const read = (id: number) => {
    const r = writeJobsRepo.get(t.db, id)!;
    return Object.fromEntries(
      (["requestJson", "leadJson", "expectedJson", "restoreJson"] as const).map((k) => [
        k,
        JSON.parse(r[k]!),
      ]),
    );
  };
  const parsed = (r: ReturnType<typeof row>) =>
    Object.fromEntries(Object.entries(r).map(([k, v]) => [k, JSON.parse(v)]));
  for (const id of [done, failed]) expect(read(id)).toEqual(parsed(row()));
  for (const id of [other, pending, running]) {
    expect(read(id)).toEqual(parsed(row("secret-pass-1")));
  }
});
