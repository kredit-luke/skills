// Bots' Jira triggers (bot-triggers.ts) against a fake search, and the Jira tracker's search.

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "../../shared/api.ts";
import { JiraTriggers, JIRA_TRIGGER_LIMIT, jiraTriggerPrompt, type TriggerBot } from "../src/bot-triggers.ts";
import { builderPrompt, checkBot } from "../src/bots.ts";
import { JiraTracker } from "../src/issues/jira.ts";
import type { FoundIssue } from "../src/issues/index.ts";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-bot-triggers-"));
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

const issue = (key: string, updated: string, title = `Issue ${key}`): FoundIssue => ({ key, title, state: "Waiting", updated, url: `https://acme.atlassian.net/browse/${key}` });

const watcher = checkBot({ id: "jira-watch", name: "Jira watch", instructions: "Answer what's waiting on me.", jira: { jql: "assignee = currentUser()", everyMinutes: 5 } });

/** A poller on a fake search and a fake run launcher, with a clock the test moves. */
function rig(opts: { bots?: TriggerBot[]; source?: "team" | "personal" } = {}) {
  let results: FoundIssue[] = [];
  let failWith: string | null = null;
  let truncated = false;
  let clock = Date.parse("2026-12-16T09:00:00Z");
  let refuse: string | null = null;
  const busy = new Set<string>();
  const fired: { bot: Bot; prompt: string; id: string }[] = [];
  const searches: string[] = [];
  const list: TriggerBot[] = opts.bots || [{ bot: watcher, source: opts.source || "personal", problem: null }];
  const file = path.join(fs.mkdtempSync(path.join(TMP, "s-")), "bot-triggers.json");
  const t = new JiraTriggers(file, {
    bots: () => list,
    search: async (jql, limit) => {
      searches.push(jql);
      assert.equal(limit, JIRA_TRIGGER_LIMIT);
      if (failWith) throw new Error(failWith);
      return { issues: results, truncated };
    },
    fire: (bot, prompt) => {
      if (refuse) throw new Error(refuse);
      const id = `run-${fired.length + 1}`;
      fired.push({ bot, prompt, id });
      return id;
    },
    busy: (id) => (busy.has(id) ? "still working" : null),
    now: () => clock,
  });
  return {
    t, file, fired, searches, busy, list,
    set: (r: FoundIssue[], more = false) => { results = r; truncated = more; },
    fail: (msg: string | null) => { failWith = msg; },
    refuse: (msg: string | null) => { refuse = msg; },
    later: (minutes: number) => { clock += minutes * 60_000; },
  };
}

test("checkBot: a Jira trigger is a JQL and how often (5 minutes by default); an empty one is left out", () => {
  assert.deepEqual(checkBot({ id: "a", name: "A", instructions: "x", jira: { jql: " project = ENG " } }).jira, { jql: "project = ENG", everyMinutes: 5 });
  assert.equal(checkBot({ id: "a", name: "A", instructions: "x", jira: { jql: "", everyMinutes: 10 } }).jira, undefined);
  assert.throws(() => checkBot({ id: "a", name: "A", instructions: "x", jira: { jql: "x", everyMinutes: 1 } }), /every 2 to 1440 minutes/);
  assert.throws(() => checkBot({ id: "a", name: "A", instructions: "x", jira: { jql: "x", everyMinutes: 2.5 } }), /every 2 to 1440 minutes/);
  assert.throws(() => checkBot({ id: "a", name: "A", instructions: "x", jira: { jql: "x".repeat(2001) } }), /longer than 2000/);
  assert.match(builderPrompt({ workspaces: ["main"] }), /- jira: \{"jql":"…","everyMinutes":5\}/);
});

test("the first search is the baseline; a new issue or a changed one starts a run, one that leaves doesn't", async () => {
  const r = rig();
  r.set([issue("ENG-1", "t1"), issue("ENG-2", "t1")]);
  await r.t.tick();
  assert.equal(r.fired.length, 0, "what already matches doesn't fire");
  assert.deepEqual(r.searches, ["assignee = currentUser()"]);

  // Not due yet: no search.
  r.later(2);
  await r.t.tick();
  assert.equal(r.searches.length, 1);

  // Nothing changed.
  r.later(3);
  await r.t.tick();
  assert.equal(r.searches.length, 2);
  assert.equal(r.fired.length, 0);

  // ENG-2 changed, ENG-3 joined, ENG-1 left.
  r.set([issue("ENG-3", "t2", "Needs an answer"), issue("ENG-2", "t2")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 1);
  assert.equal(r.fired[0].bot.id, "jira-watch");
  const p = r.fired[0].prompt;
  assert.match(p, /found 1 new and 1 changed issues/);
  assert.match(p, /Search: assignee = currentUser\(\)/);
  assert.match(p, /New in the results:\n- ENG-3: Needs an answer \[Waiting\] https:\/\/acme\.atlassian\.net\/browse\/ENG-3/);
  assert.match(p, /Changed since the last check:\n- ENG-2: /);
  assert.doesNotMatch(p, /ENG-1/);
  const v = r.t.view(r.list[0])!;
  assert.deepEqual({ on: v.on, count: v.count, lastRunId: v.lastRunId, error: v.error }, { on: true, count: 2, lastRunId: "run-1", error: null });
  assert.equal(v.firedAt, v.checkedAt);

  // ENG-1 coming back is new again.
  r.set([issue("ENG-1", "t1"), issue("ENG-3", "t2"), issue("ENG-2", "t2")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 2);
  assert.match(r.fired[1].prompt, /found 1 new issue\./);
});

test("while its last run is busy, changes wait and are reported together once it's done", async () => {
  const r = rig();
  r.set([issue("ENG-1", "t1")]);
  await r.t.tick();
  r.set([issue("ENG-1", "t2")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 1);
  r.busy.add("run-1");
  r.set([issue("ENG-1", "t2"), issue("ENG-4", "t3")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 1, "held while run-1 works");
  r.busy.delete("run-1");
  r.set([issue("ENG-1", "t3"), issue("ENG-4", "t3")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 2);
  assert.match(r.fired[1].prompt, /found 1 new and 1 changed issues/);
});

test("a failed search or a refused run says why, and the same changes are tried again", async () => {
  const r = rig();
  r.fail("Jira isn't connected.");
  await r.t.tick();
  assert.equal(r.t.view(r.list[0])!.error, "Jira isn't connected.");
  r.fail(null);
  r.set([issue("ENG-1", "t1")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.t.view(r.list[0])!.error, null);
  r.set([issue("ENG-1", "t2")]);
  r.refuse("The session limit is reached.");
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 0);
  assert.equal(r.t.view(r.list[0])!.error, "Couldn't start a run: The session limit is reached.");
  r.refuse(null);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 1);
  assert.match(r.fired[0].prompt, /1 changed issue\./);
});

test("a changed JQL starts afresh; the state survives a restart; a deleted bot's goes", async () => {
  const r = rig();
  r.set([issue("ENG-1", "t1")]);
  await r.t.tick();
  r.list[0] = { ...r.list[0], bot: { ...watcher, jira: { jql: "project = OPS", everyMinutes: 5 } } };
  r.set([issue("OPS-1", "t1")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 0, "a new search is a new baseline");
  // A restart reads the file back: no change, no run.
  const again = new JiraTriggers(r.file, { bots: () => r.list, search: async () => ({ issues: [issue("OPS-1", "t1")], truncated: false }), fire: () => { throw new Error("should not fire"); }, busy: () => null });
  await again.check(r.list[0].bot);
  r.list.length = 0;
  await r.t.tick();
  assert.deepEqual(JSON.parse(fs.readFileSync(r.file, "utf-8")), {});
});

test("a team bot's trigger is off until you turn it on, which starts afresh; a bot with a problem never checks", async () => {
  const r = rig({ source: "team" });
  r.set([issue("ENG-1", "t1")]);
  await r.t.tick();
  assert.equal(r.searches.length, 0);
  assert.equal(r.t.view(r.list[0])!.on, false);
  r.t.setOn("jira-watch", true);
  await r.t.tick();
  assert.equal(r.searches.length, 1);
  assert.equal(r.fired.length, 0, "turning it on reads a baseline");
  r.t.setOn("jira-watch", false);
  r.later(10);
  await r.t.tick();
  assert.equal(r.searches.length, 1);

  const broken = rig({ bots: [{ bot: watcher, source: "personal", problem: "bot.json isn't valid JSON" }] });
  await broken.t.tick();
  assert.equal(broken.searches.length, 0);
  // No trigger, no view.
  assert.equal(broken.t.view({ bot: checkBot({ id: "b", name: "B", instructions: "x" }), source: "personal", problem: null }), null);
});

test("an older check still in flight when the JQL changed doesn't overwrite the new baseline", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const list: TriggerBot[] = [{ bot: watcher, source: "personal", problem: null }];
  const fired: string[] = [];
  const file = path.join(fs.mkdtempSync(path.join(TMP, "s-")), "bot-triggers.json");
  const t = new JiraTriggers(file, {
    bots: () => list,
    search: async (jql) => {
      if (jql === "assignee = currentUser()") { await gate; return { issues: [issue("OLD-1", "t1")], truncated: false }; }
      return { issues: [issue("NEW-1", "t1")], truncated: false };
    },
    fire: (_b, prompt) => { fired.push(prompt); return `run-${fired.length}`; },
    busy: () => null,
  });
  const slow = t.check(watcher); // a tick's check on the old JQL
  const newer = { ...watcher, jira: { jql: "project = NEW", everyMinutes: 5 } };
  list[0] = { ...list[0], bot: newer };
  await t.check(newer); // the save's check: the new baseline
  release();
  await slow;
  const saved = JSON.parse(fs.readFileSync(file, "utf-8"))["jira-watch"];
  assert.equal(saved.jql, "project = NEW");
  assert.deepEqual(Object.keys(saved.seen), ["NEW-1"]);
  // The next check on the new JQL is a normal one: nothing new, no run.
  await t.check(newer);
  assert.equal(fired.length, 0);
});

test("taking the search out forgets the baseline (whether it's on stays), so adding it back starts afresh", async () => {
  const r = rig({ source: "team" });
  r.t.setOn("jira-watch", true);
  r.set([issue("ENG-1", "t1")]);
  await r.t.tick();
  const plain = checkBot({ id: "jira-watch", name: "Jira watch", instructions: "x" });
  r.list[0] = { ...r.list[0], bot: plain };
  await r.t.tick();
  r.list[0] = { ...r.list[0], bot: watcher };
  r.set([issue("ENG-1", "t2"), issue("ENG-9", "t1")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 0, "changes made while it had no search don't fire");
  assert.equal(r.t.view(r.list[0])!.on, true);
  r.set([issue("ENG-1", "t3"), issue("ENG-9", "t1")]);
  r.later(5);
  await r.t.tick();
  assert.equal(r.fired.length, 1);
});

test("a ledger that can't be written is logged, not an unhandled rejection", async () => {
  const file = path.join(fs.mkdtempSync(path.join(TMP, "s-")), "bot-triggers.json");
  const t = new JiraTriggers(file, { bots: () => [{ bot: watcher, source: "personal", problem: null }], search: async () => ({ issues: [], truncated: false }), fire: () => "x", busy: () => null, now: () => clock });
  let clock = Date.parse("2026-12-16T09:00:00Z");
  (t as any).save = () => { throw new Error("EROFS: read-only file system"); };
  await assert.rejects(() => t.tick(), /EROFS/);
  const logged: string[] = [];
  const error = console.error;
  console.error = (m: string) => { logged.push(m); };
  clock += 10 * 60_000;
  try { await t.safeTick(); } finally { console.error = error; }
  assert.deepEqual(logged, ["Bot Jira triggers: EROFS: read-only file system"]);
});

test("jiraTriggerPrompt says when the list was cut off", () => {
  assert.match(jiraTriggerPrompt(watcher, [issue("ENG-1", "t")], [], true), new RegExp(`Only the ${JIRA_TRIGGER_LIMIT} most recently updated`));
});

test("JiraTracker.search: newest-updated first unless the JQL orders itself, and maps what a trigger needs", async () => {
  const ledger = fs.mkdtempSync(path.join(TMP, "ledger-"));
  fs.writeFileSync(path.join(ledger, "jira-api-token"), "ada@acme.example:ATATT0123456789");
  const jira = new JiraTracker(ledger, { kind: "jira", site: "acme.atlassian.net", projects: [] } as any);
  const asked: any[] = [];
  (jira as any)._get = async (_c: any, p: string, body: any) => {
    asked.push({ p, body });
    return { issues: [{ key: "ENG-7", fields: { summary: "Waiting", status: { name: "Blocked" }, updated: "2026-12-16T09:00:00.000+0000" } }], nextPageToken: "more" };
  };
  const res = await jira.search("assignee = currentUser() OR reporter = currentUser()", 50);
  assert.equal(asked[0].p, "/rest/api/3/search/jql");
  assert.equal(asked[0].body.jql, "(assignee = currentUser() OR reporter = currentUser()) ORDER BY updated DESC");
  assert.equal(asked[0].body.maxResults, 50);
  assert.deepEqual(res, { issues: [{ key: "ENG-7", title: "Waiting", state: "Blocked", updated: "2026-12-16T09:00:00.000+0000", url: "https://acme.atlassian.net/browse/ENG-7" }], truncated: true });
  await jira.search("project = ENG order by created", 10);
  assert.equal(asked[1].body.jql, "project = ENG order by created");
  // "order by" inside a quoted value isn't an ordering clause.
  await jira.search('summary ~ "order by"', 10);
  assert.equal(asked[2].body.jql, '(summary ~ "order by") ORDER BY updated DESC');
  const none = new JiraTracker(fs.mkdtempSync(path.join(TMP, "ledger-")), { kind: "jira", site: "acme.atlassian.net", projects: [] } as any);
  await assert.rejects(() => none.search("x", 5), /Jira isn't connected/);
});
