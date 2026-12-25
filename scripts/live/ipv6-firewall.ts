// live:ipv6-firewall -- add ONE throwaway IPv6 firewall rule, read the list back
// to see it, remove it, read the list back to see it gone. The add and remove
// are the panel's own (features/ipv6: addRule, removeRule), so a run proves the
// UI's bodies. Body source: docs/protocol/ipv6.md ("IPv6 firewall writes"):
//   add    0x4231 {"operation":"add","params":{"firewall_list":[{ip, port:int, protocol, name:b64}]}}
//   modify 0x4233 {"operation":"edit","params":{"firewall_list":[{id, ip, port:int, protocol, name:b64}]}}
//   remove 0x4232 {"operation":"remove","params":{"firewall_list":[{"id":"<id>"}]}}
//
//   vp run live:ipv6-firewall --link ethernet --confirm ipv6-firewall [--yes] [--dry-run]
//        [--ip <ipv6>] [--port <1-65535>] [--protocol tcp|udp|all]
//        [--edit]   between the add and the remove, change the throwaway rule's name, address,
//                   port and protocol with one modify (0x4233, editedRule below)
//
//   needs DECO_MODE=live, DECO_HOST, DECO_EMAIL, DECO_PASSWORD; close the Deco
//   app first; the panel host on Ethernet; the user at home; no panel server running.
//
// Why this rule is harmless: a rule lets the internet reach ONE IPv6 address on
// ONE port. The default is the documentation address 2001:db8::dec0, which no
// network routes (RFC 3849), on port 58210 (a high port nothing here uses),
// named "deco-panel-test". Even if the rule stuck, it would open nothing. The
// doc's own test plan names this address; if the Deco refuses it, pass --ip with
// the panel host's own IPv6 address instead (still an unused port: nothing listens).
//
// Safety: the firewall list needs IPv6 ON (remove fails with a Lua error while it
// is off, and an add made then could never be removed), so the run refuses
// otherwise. A remove also needs an IPv6 prefix (upstream saw it fail on a nil one),
// so the run refuses while the Deco reports no LAN prefix or IPv6 is not online. It
// refuses when the list already has a rule with this name or is full. Every write goes through the gate (snapshot, typed word `ipv6-firewall`,
// IPv6 still on, expected list length, verify the entry, audit). A failed verify
// stops all writes: nothing is retried, and a failed remove ends the run as
// STOPPED with the manual cleanup. IPv4 must be connected and online before the
// add and after each write. The session is released during the wait after each write,
// so a full run logs in up to three times (four with --edit); a rejected login is never retried (it sets
// the persisted login lock). Run by hand only, and attended.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import {
  IPV6_FIREWALL_CONFIRM,
  firewallReadSchema,
  firewallRuleSchema,
  ipv6ReadSchema,
  type FirewallRule,
} from "../../src/shared/schemas/ipv6.ts";
import { closeDb, dbFileFor, openDb, type Db } from "../../src/server/db/client.ts";
import { createLivePort } from "../../src/server/deco/port.ts";
import {
  DecoSession,
  sessionConfigFromEnv,
  type SessionDeps,
} from "../../src/server/deco/session.ts";
import { loadDotEnv, parseEnv, type Env } from "../../src/server/env.ts";
import {
  addRule,
  addRuleBody,
  editRule,
  editRuleBody,
  removeRule,
} from "../../src/server/features/ipv6/ipv6.ts";
import { createReads, ReadsUnavailableError } from "../../src/server/features/reads.ts";
import { createGate } from "../../src/server/gate/jobs.ts";
import { createLockout } from "../../src/server/gate/lockout.ts";
import { policyRepo } from "../../src/server/gate/policy.ts";
import { redact, registerSecrets } from "../../src/server/log.ts";
import { loginLockRepo } from "../../src/server/repos/loginLockRepo.ts";
import { Redactor } from "../fixtures/redact.ts";
import { LOCK_MESSAGE } from "./snapshot.ts";
import { claimLiveDb, liveDbRefusal, panelServerProbe } from "./lib/preflight.ts";
import { onInterrupt, settleRun, stopAfterSend } from "./lib/stop.ts";
import { ipv4Down } from "./lib/ipv4State.ts";

export const DEFAULT_RULE: FirewallRule = {
  ip: "2001:db8::dec0",
  port: 58210,
  protocol: "tcp",
  name: "deco-panel-test",
};

// What --edit turns the rule into: every field changes, so one pass proves them all.
export const editedRule = (rule: FirewallRule): FirewallRule => ({
  ...rule,
  // Still the documentation prefix; an --ip the user gave is kept.
  ip: rule.ip === DEFAULT_RULE.ip ? "2001:db8::dec1" : rule.ip,
  port: rule.port === 65535 ? 65534 : rule.port + 1,
  protocol: rule.protocol === "udp" ? "tcp" : "udp",
  name: `${rule.name}-edited`,
});

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export type FirewallDeps = {
  env: Env;
  // Tests: whether a panel server is running (default: its port on this host answers).
  panelRunning?: () => Promise<boolean>;
  // The LIVE database (dbFileFor("live")); tests pass a temp one.
  db: Db;
  makeSession?: () => DecoSession;
  // Skips the prompt only. The word itself (--confirm) is always required.
  yes?: boolean;
  confirm?: string;
  dryRun?: boolean;
  // Required for a real write: --link ethernet.
  link?: string;
  ip?: string;
  port?: number;
  // Default tcp.
  protocol?: string;
  // Also change the rule in place before removing it.
  edit?: boolean;
  ask?: (question: string) => Promise<string>;
  outDir?: string;
  now?: () => number;
  print?: (line: string) => void;
};

export type FirewallResult = { exitCode: number; file: string | null; bodies: unknown[] };

const cleanup = (rules: readonly FirewallRule[]) =>
  `Manual cleanup: open the Deco app -> Internet Connection -> IPv6 -> Firewall Rules, find the rule named ` +
  rules.map((r) => `"${r.name}" (port ${r.port}, ${r.protocol.toUpperCase()})`).join(" or ") +
  " and delete it. Then compare every other rule with your own list: if one is missing or changed, put it back in the app. " +
  "Check IPv4 internet is still up. Don't retry the script until the list is clean.";

export async function runIpv6Firewall(deps: FirewallDeps): Promise<FirewallResult> {
  const redactor = new Redactor();
  const print = (line: string) => (deps.print ?? console.log)(redact(line));
  const printJson = (v: unknown) => print(JSON.stringify(redactor.redact(v)));
  const now = deps.now ?? Date.now;
  const refuse = (why: string): FirewallResult => {
    print(`Refusing to run: ${why}`);
    return { exitCode: 2, file: null, bodies: [] };
  };

  if (deps.env.DECO_MODE !== "live") return refuse("set DECO_MODE=live.");
  const parsed = firewallRuleSchema.safeParse({
    ...DEFAULT_RULE,
    ...(deps.ip !== undefined && { ip: deps.ip }),
    ...(deps.port !== undefined && { port: deps.port }),
    ...(deps.protocol !== undefined && { protocol: deps.protocol }),
  });
  if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "invalid rule");
  const rule = parsed.data;
  const edited = deps.edit ? editedRule(rule) : null;
  // Every form our rule may have in the list.
  const forms = edited ? [rule, edited] : [rule];
  if (!deps.dryRun && !deps.confirm) {
    return refuse(`pass --confirm <word> (${IPV6_FIREWALL_CONFIRM}); there is no default.`);
  }
  if (!deps.dryRun && deps.link !== "ethernet") {
    return refuse("pass --link ethernet: this write is never run over Wi-Fi.");
  }
  const stopped = policyRepo.stopped(deps.db);
  if (stopped) return refuse(`writes are stopped (job ${stopped.jobId}: ${stopped.reason}).`);
  if (loginLockRepo.get(deps.db).locked) return refuse("logins are locked; see the runbook.");
  // Another run's jobs are never resumed here, and one writer at a time.
  const busy = await liveDbRefusal(deps.db, deps.panelRunning ?? panelServerProbe(deps.env));
  if (busy) return refuse(busy);

  const session =
    deps.makeSession?.() ??
    new DecoSession({ db: deps.db, config: sessionConfigFromEnv(deps.env) } satisfies SessionDeps);
  const inner = createLivePort(session);
  const reads = createReads({ port: inner, session: { status: () => session.status() }, now });
  const gate = createGate({
    db: deps.db,
    mode: "live",
    port: inner,
    session,
    lockout: createLockout(),
    enabledAreas: ["ipv6-firewall"],
    allowUnverified: true,
    holdFullWhenNeverClosed: true,
  });

  const startedAt = now();
  let exitCode = 0;
  let firmware: string | null = null;
  const jobs: { id: number; write: string; state: string; error: string | null }[] = [];
  const bodies: unknown[] = [];
  const points: {
    label: string;
    dial_status?: unknown;
    inet_status?: unknown;
    ipv6Online: boolean;
  }[] = [];
  let ipv6Online = false;
  const lists: { label: string; count: number | null; ours: boolean | null; entries: unknown[] }[] =
    [];
  let ruleId: string | null = null;
  let addTried = false;
  const haltIfSent = stopAfterSend(deps.db, now, () => gate.createdIds());
  // Ctrl-C or kill: revert any pending change, persist the stop, let go of the session.
  const offInterrupt = onInterrupt({
    db: deps.db,
    gate: gate,
    halt: haltIfSent,
    close: () => session.close(),
    print,
  });
  const stop = (why: string) => {
    exitCode = 1;
    print(`STOPPED: ${why}`);
    // A run that queued a write really stops the gate; a printed line is not a stop.
    const halted = haltIfSent(why);
    if (halted) print(halted);
  };
  const ipv4Of = (v: unknown) => {
    const r = isObj(v) && isObj(v.ipv4) ? v.ipv4 : {};
    return { dial_status: r.dial_status, inet_status: r.inet_status };
  };
  // IPv4 must be connected and online at every point.
  // IPv6 is recorded beside it; it must be back online by the end of the run.
  const checkIpv4 = async (label: string): Promise<boolean> => {
    try {
      const net = await inner.read("INTERNET_GET");
      const v = ipv4Of(net);
      ipv6Online = isObj(net) && isObj(net.ipv6) && net.ipv6.inet_status === "online";
      points.push({ label, ...v, ipv6Online });
      print(`IPv4 ${label}: ${JSON.stringify(v)}, IPv6 ${ipv6Online ? "online" : "NOT online"}`);
      if (v.dial_status !== "connected" || v.inet_status !== "online") {
        stop(ipv4Down(label, v));
        return false;
      }
      return true;
    } catch (err) {
      stop(`INTERNET_GET failed ${label} (${redact(err)}); check the Deco by hand`);
      return false;
    }
  };
  // Our rule in a list read: the add's own name, port and protocol (the id is the router's).
  const b64 = (v: string) => Buffer.from(v, "utf8").toString("base64");
  const entriesOf = (list: unknown) => firewallReadSchema.parse(list).firewall_list;
  const is = (e: ReturnType<typeof entriesOf>[number], r: FirewallRule) =>
    e.name === b64(r.name) && Number(e.port) === r.port && e.protocol === r.protocol;
  const isOurs = (e: ReturnType<typeof entriesOf>[number]) => forms.some((r) => is(e, r));
  const ours = (list: unknown) => entriesOf(list).filter(isOurs);
  // Every rule that is not ours, content only and in no order: the user's rules must read the
  // same after each write. Their ids are printed apart (the Deco may renumber them).
  const others = (list: unknown) => entriesOf(list).filter((e) => !isOurs(e));
  const content = (list: unknown) =>
    JSON.stringify(
      others(list)
        .map(({ id: _id, ...e }) =>
          JSON.stringify(Object.entries(e).sort(([a], [b]) => (a < b ? -1 : 1))),
        )
        .sort(),
    );
  const othersKept = (label: string, was: unknown, is: unknown): boolean => {
    const ids = (l: unknown) => JSON.stringify(others(l).map((e) => e.id));
    print(`other rules ${label}: ids ${ids(was)} -> ${ids(is)}`);
    if (content(was) === content(is)) return true;
    stop(
      `a rule that is not ours changed ${label}; nothing more is sent. Check the list in the app`,
    );
    return false;
  };
  // How the Deco stored each rule on our port, without the address itself.
  const stored = (list: unknown) =>
    entriesOf(list)
      .filter((e) => forms.some((r) => Number(e.port) === r.port))
      .map((e) => ({
        id: e.id,
        portType: typeof e.port,
        protocol: e.protocol,
        ipAsSent: forms.some((r) => is(e, r) && e.ip === r.ip),
        nameAsSent: forms.some((r) => e.name === b64(r.name)),
        keys: Object.keys(e).sort(),
      }));
  const record = (label: string, list: unknown) => {
    const n = firewallReadSchema.parse(list).firewall_list.length;
    const entries = stored(list);
    lists.push({ label, count: n, ours: ours(list).length > 0, entries });
    print(
      `firewall list ${label}: ${n} rule(s), ours ${ours(list).length > 0 ? "present" : "absent"}`,
    );
    if (entries.length > 0) print(`stored as: ${JSON.stringify(entries)}`);
  };
  // A write's jobs, then the post-write wait before anything is read.
  const finish = async (
    label: string,
    write: string,
    started: Awaited<ReturnType<typeof addRule>>,
  ) => {
    if (!started.ok) {
      stop(`${label} refused (${started.reason ?? started.kind}): ${started.error}`);
      return false;
    }
    const done = (await started.finished).map((j) => ({
      id: j.id,
      write,
      state: j.state,
      error: j.error,
    }));
    jobs.push(...done);
    for (const j of done)
      print(`${label} job ${j.id}: ${j.state}${j.error ? ` - ${j.error}` : ""}`);
    await gate.settled();
    if (done.some((j) => j.state !== "done")) {
      stop(`the ${label} did not finish as done`);
      return false;
    }
    return true;
  };

  // --edit: one modify of our own rule. The list as read after it, or null when the run stopped.
  const editStep = async (to: FirewallRule, id: string, basedOn: unknown, first: unknown) => {
    reads.invalidate("IPV6_FIREWALL_LIST_GET");
    const ok = await finish(
      "edit",
      "IPV6_FIREWALL_LIST_MODIFY",
      await editRule(
        { reads, gate, panelPort: deps.env.PORT, anyAddress: true },
        { id, rule: to, basedOn, confirm: deps.confirm! },
      ),
    );
    const label = ok ? "after the edit" : "after the failed edit";
    const now = await inner.read("IPV6_FIREWALL_LIST_GET");
    record(label, now);
    const mine = ours(now);
    if (
      ok &&
      (mine.length !== 1 || !is(mine[0]!, to) || mine[0]!.ip !== to.ip || mine[0]!.id === undefined)
    ) {
      stop("the list does not show exactly the edited rule; nothing more is sent");
    }
    const kept = othersKept(label, first, now);
    const up = await checkIpv4(label);
    return ok && kept && up && exitCode === 0 ? now : null;
  };

  try {
    let v6: unknown;
    let list: unknown;
    let net: unknown;
    try {
      v6 = (await reads.get("IPV6_GET")).value;
      list = (await reads.get("IPV6_FIREWALL_LIST_GET")).value;
      net = (await reads.get("INTERNET_GET")).value;
    } catch (err) {
      if (session.status().state === "login_locked") {
        print(LOCK_MESSAGE);
        stop("the Deco rejected the login");
      } else {
        stop(
          `could not read the IPv6 state: ${err instanceof ReadsUnavailableError ? err.message : redact(err)}`,
        );
      }
      return { exitCode, file: null, bodies };
    }
    firmware = session.status().firmware;
    print("IPV6_FIREWALL_LIST_GET (addresses redacted):");
    printJson(list);
    if (!ipv6ReadSchema.parse(v6).enable_ipv6) {
      stop(
        "IPv6 is off: the firewall list cannot be edited (a rule added now could not be removed); nothing sent",
      );
      return { exitCode, file: null, bodies };
    }
    const prefix = String(ipv6ReadSchema.parse(v6).lan?.prefix ?? "").trim();
    const net6 = isObj(net) && isObj(net.ipv6) ? net.ipv6 : {};
    print(
      `IPv6: LAN prefix ${prefix ? "present" : "missing"}, dial ${String(net6.dial_status)}, internet ${String(net6.inet_status)}`,
    );
    if (!prefix || net6.inet_status !== "online") {
      stop(
        "IPv6 is on but the Deco reports no LAN prefix or IPv6 is not online: a rule added now might not be removable; nothing sent. Don't change IPv6 to fix this without asking",
      );
      return { exitCode, file: null, bodies };
    }
    const before = firewallReadSchema.parse(list);
    if (ours(list).length > 0) {
      stop(
        `a rule named "${rule.name}" is already in the list; clean it up first. ${cleanup(forms)}`,
      );
      return { exitCode, file: null, bodies };
    }
    if (
      before.firewall_list_limit !== undefined &&
      before.firewall_list.length >= before.firewall_list_limit
    ) {
      stop("the rule list is full; nothing sent");
      return { exitCode, file: null, bodies };
    }

    const addBody = addRuleBody(rule);
    bodies.push(addBody);
    print("add (address redacted):");
    printJson(addBody);
    print(
      'remove: {"operation":"remove","params":{"firewall_list":[{"id":"<the new rule\'s id>"}]}}',
    );
    if (edited) {
      const body = editRuleBody("<the new rule's id>", edited);
      bodies.push(body);
      print("edit (address redacted):");
      printJson(body);
    }
    if (deps.dryRun) {
      print("dry run: nothing was written");
      return { exitCode: 0, file: null, bodies };
    }
    print("This opens, then closes, one inbound IPv6 rule. Before you type the word:");
    if (edited) {
      print("  - it also EDITS that rule (0x4233), verified on this Deco 2026-12-24: at worst");
      print("    the Deco changes or drops one of YOUR rules, and nothing puts it back for you.");
      print("    Note every existing rule from the Deco app first");
    }
    print("  - the panel host is on Ethernet; you are at home; no panel server is running");
    print("  - the Deco app is closed during the run, but ready on a phone as the fallback");
    if (!deps.yes) {
      const ask =
        deps.ask ??
        (async (q) => {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          try {
            return await rl.question(q);
          } finally {
            rl.close();
          }
        });
      if ((await ask("Type the --confirm word to send this: ")).trim() !== deps.confirm) {
        stop("not confirmed; nothing sent");
        return { exitCode: 2, file: null, bodies };
      }
    }

    if (!(await checkIpv4("before the add"))) return { exitCode, file: null, bodies };

    // 1. add
    const confirm = deps.confirm!;
    // From here on a stop may have left the rule behind, even if no read showed it.
    addTried = true;
    if (
      !(await finish(
        "add",
        "IPV6_FIREWALL_LIST_ADD",
        await addRule(
          { reads, gate, panelPort: deps.env.PORT, anyAddress: true },
          { rule, basedOn: list, confirm },
        ),
      ))
    ) {
      // Read only, nothing more is sent: what the Deco holds and whether IPv4 is still up.
      try {
        record("after the failed add", await inner.read("IPV6_FIREWALL_LIST_GET"));
        await checkIpv4("after the failed add");
      } catch (err) {
        print(`the list could not be read again (${redact(err)}); check the Deco by hand`);
      }
    } else {
      try {
        const afterAdd = await inner.read("IPV6_FIREWALL_LIST_GET");
        record("after the add", afterAdd);
        const mine = ours(afterAdd);
        if (mine.length !== 1 || mine[0]!.id === undefined) {
          stop(
            `the list does not show exactly one new rule (${mine.length}); the run stops here and sends nothing more`,
          );
        } else if (
          othersKept("after the add", list, afterAdd) &&
          (await checkIpv4("after the add"))
        ) {
          ruleId = String(mine[0]!.id);
          const held = edited ? await editStep(edited, ruleId, afterAdd, list) : afterAdd;
          // null: the run is stopped, and nothing else is sent.
          if (held !== null) {
            // 3. remove, based on the very read the id came from: a list that changed since is
            // refused as stale, so a renumbered id can never name another rule.
            ruleId = String(ours(held)[0]!.id);
            reads.invalidate("IPV6_FIREWALL_LIST_GET");
            if (
              await finish(
                "remove",
                "IPV6_FIREWALL_LIST_REMOVE",
                await removeRule({ reads, gate }, { id: ruleId, basedOn: held, confirm }),
              )
            ) {
              const afterRemove = await inner.read("IPV6_FIREWALL_LIST_GET");
              record("after the remove", afterRemove);
              if (ours(afterRemove).length > 0) {
                stop("the rule is still in the list after the remove");
              } else if (
                firewallReadSchema.parse(afterRemove).firewall_list.length !==
                before.firewall_list.length
              ) {
                stop("the list has a different number of rules than before the run");
              } else if (!othersKept("after the remove", list, afterRemove)) {
                // stopped: nothing more to send
              } else if (await checkIpv4("after the remove")) {
                print("removed: the list is back to what it was");
                if (!ipv6Online) stop("IPv6 is not online after the run; check it by hand");
              }
            }
          }
        }
      } catch (err) {
        stop(`a read-back failed (${redact(err)}); check the Deco by hand`);
      }
    }
  } finally {
    // Every job this run queued (an undo included) finishes while the session and
    // the database are still open; a change still waiting for Keep or Revert is
    // reverted and writes stop. Only then is a held stop applied.
    await settleRun({ gate: gate, halt: haltIfSent, print });
    // Always let go of the Deco's one admin session.
    await session.close();
    offInterrupt();
    // A stop held back while a job of this run was moving (it would have refused it).
    const halted = haltIfSent.flush();
    if (halted) print(halted);
  }

  const summary = redactor.redact({
    startedAt,
    link: deps.link,
    firmware,
    bodies,
    jobs,
    ruleId,
    lists,
    ipv4: points,
  });
  const dir = deps.outDir ?? join("data", "ipv6-firewall");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date(startedAt).toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
  // A stop after the add may have left the rule behind.
  if (exitCode !== 0 && (addTried || ruleId !== null || lists.some((l) => l.ours))) {
    print(cleanup(forms));
  }
  print(`results: ${file}`);
  print("session released");
  return { exitCode, file, bodies };
}

async function main(): Promise<void> {
  const args = process.argv;
  const arg = (name: string) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  loadDotEnv();
  const env = parseEnv();
  registerSecrets(env);
  if (env.DECO_MODE !== "live") {
    console.log("live:ipv6-firewall talks to the real Deco: set DECO_MODE=live. Refusing to run.");
    process.exitCode = 2;
    return;
  }
  const port = arg("--port");
  claimLiveDb(env);
  const db = openDb(env.DATA_DIR, env.MIGRATIONS_DIR, dbFileFor("live"));
  try {
    const { exitCode } = await runIpv6Firewall({
      env,
      db,
      yes: args.includes("--yes"),
      confirm: arg("--confirm"),
      dryRun: args.includes("--dry-run"),
      link: arg("--link"),
      ip: arg("--ip"),
      port: port === undefined ? undefined : Number(port),
      // A bare --protocol must not fall back to tcp.
      protocol: args.includes("--protocol") ? (arg("--protocol") ?? "") : undefined,
      edit: args.includes("--edit"),
      outDir: join(env.DATA_DIR, "ipv6-firewall"),
    });
    process.exitCode = exitCode;
  } finally {
    closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(redact(err));
    process.exitCode = 1;
  });
}
