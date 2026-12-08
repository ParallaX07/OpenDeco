// The fake Deco applies the client, block and reservation writes to its reads,
// so a feature round-trip verifies against it.

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import { makeTempDb } from "../../db/testDb.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { DecoSession } from "../session.ts";
import { discover } from "../tdp.ts";
import { mintGateTicket } from "../ticket.ts";
import { startFakeDeco, type FakeDeco } from "./index.ts";

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restore: () => void;
let session: DecoSession;

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.resetState();
  t = makeTempDb();
  restore = overrideLimits({ minRequestGapMs: 0, lockedPortProbeGapMs: 0 });
  session = new DecoSession({
    db: t.db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
  });
});
afterEach(async () => {
  await session.close();
  restore();
  t.cleanup();
});

const write = (op: number, area: string, body: unknown) =>
  session.write(op, body as never, mintGateTicket({ area, jobId: 1 }));
const get = async (op: number) => (await session.read(op)).result as any;

it("applies rename, block, unblock and the reservation writes", async () => {
  const list = (await get(0x4012)).client_list;
  const mac = list[2].mac;
  await write(0x4013, "clients", {
    operation: "set",
    params: { client_list: [{ mac, name: "TmV3", user_set_name_type: true }] },
  });
  const renamed = (await get(0x4012)).client_list.find((c: any) => c.mac === mac);
  expect(renamed).toMatchObject({ name: "TmV3", client_type: list[2].client_type });
  expect(renamed).not.toHaveProperty("user_set_name_type");

  await write(0x4017, "clients", {
    operation: "block",
    params: { client_list: [{ mac, name: "TmV3", client_type: "phone" }] },
  });
  expect((await get(0x4018)).client_list.map((c: any) => c.mac)).toContain(mac);
  await write(0x4019, "clients", { operation: "unblock", params: { client_list: [mac] } });
  expect((await get(0x4018)).client_list.map((c: any) => c.mac)).not.toContain(mac);

  const before = (await get(0x40c0)).reservation_list;
  await write(0x40c1, "reservations", {
    operation: "add",
    params: { reservation_list: [{ mac: "02-00-00-00-00-01", ip: "192.168.68.240" }] },
  });
  await write(0x40c2, "reservations", {
    operation: "edit",
    params: {
      original_mac: "02-00-00-00-00-01",
      original_ip: "192.168.68.240",
      mac: "02-00-00-00-00-01",
      ip: "192.168.68.241",
    },
  });
  expect((await get(0x40c0)).reservation_list).toContainEqual({
    mac: "02-00-00-00-00-01",
    ip: "192.168.68.241",
  });
  await write(0x40c3, "reservations", {
    operation: "remove",
    params: { reservation_list: ["02-00-00-00-00-01"] },
  });
  expect((await get(0x40c0)).reservation_list).toEqual(before);
});
