import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { loginLockRepo } from "./loginLockRepo.ts";
import { settingsRepo } from "./settingsRepo.ts";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

describe("loginLockRepo", () => {
  it("is unlocked by default, persists a lock across reopening, and clears", () => {
    const t = makeTempDb();
    expect(loginLockRepo.get(t.db)).toEqual({ locked: false, reason: null, lockedAt: null });

    loginLockRepo.set(t.db, "login failed", 1234);
    loginLockRepo.set(t.db, "login failed again", 5678); // upsert, still one row
    const reopened = t.reopen();
    cleanup = () => t.cleanup(reopened);
    expect(loginLockRepo.get(reopened)).toEqual({
      locked: true,
      reason: "login failed again",
      lockedAt: 5678,
    });

    loginLockRepo.clear(reopened);
    expect(loginLockRepo.get(reopened).locked).toBe(false);
  });
});

describe("loginLockRepo attempt marker", () => {
  it("is no lock while this process logs in, and a lock if it is still there after a restart", () => {
    const t = makeTempDb();
    loginLockRepo.beginAttempt(t.db, 42);
    expect(loginLockRepo.get(t.db).locked).toBe(false);

    const reopened = t.reopen();
    cleanup = () => t.cleanup(reopened);
    expect(loginLockRepo.get(reopened)).toEqual({
      locked: true,
      reason: "the panel stopped during a login; re-enter the password to try again",
      lockedAt: 42,
    });
    loginLockRepo.clear(reopened);
    expect(loginLockRepo.get(reopened).locked).toBe(false);
  });

  it("latches a lock that could not be saved, until clear", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    t.db.$client.exec(
      "CREATE TRIGGER full BEFORE INSERT ON login_lock BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(() => loginLockRepo.set(t.db, "rejected", 7)).toThrow(/disk full/);
    expect(loginLockRepo.get(t.db)).toEqual({ locked: true, reason: "rejected", lockedAt: 7 });
    loginLockRepo.clear(t.db);
    expect(loginLockRepo.get(t.db).locked).toBe(false);
  });
});

describe("settingsRepo", () => {
  it("round-trips JSON values and overwrites", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    expect(settingsRepo.get(t.db, "theme")).toBeUndefined();
    settingsRepo.set(t.db, "theme", { mode: "dark" }, 1);
    settingsRepo.set(t.db, "theme", { mode: "light" }, 2);
    expect(settingsRepo.get(t.db, "theme")).toEqual({ mode: "light" });
    settingsRepo.remove(t.db, "theme");
    settingsRepo.remove(t.db, "theme"); // removing a missing key is fine
    expect(settingsRepo.get(t.db, "theme")).toBeUndefined();
  });
});
