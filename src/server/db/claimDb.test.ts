import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { claimDb } from "./client.ts";

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "claim-"));
});
// Windows cannot delete a file this process still holds; the OS temp folder clears it.
afterEach(() => {
  if (process.platform !== "win32") rmSync(folder, { recursive: true, force: true });
});

it("refuses a database another panel holds, and takes one a dead process left", () => {
  const other = new Database(join(folder, "a.db.lock"));
  other.exec("BEGIN EXCLUSIVE");
  expect(claimDb(folder, "a.db")).toBe(false);
  // The demo's database is another file: it may run beside the real one.
  expect(claimDb(folder, "b.db")).toBe(true);
  other.close();
  expect(claimDb(folder, "a.db")).toBe(true);
  expect(claimDb(folder, "a.db")).toBe(false);
});

it("lets go when the process is killed", () => {
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `const D=require("better-sqlite3");const d=new D(process.argv[1]);d.exec("BEGIN EXCLUSIVE");process.kill(process.pid,"SIGKILL")`,
      join(folder, "a.db.lock"),
    ],
    { cwd: process.cwd() },
  );
  expect(child.error).toBeUndefined();
  expect(claimDb(folder, "a.db")).toBe(true);
});
