import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { parseQuestion, parseWatch, stripBlock, toolLabel, backgroundWarning, normaliseMeta, lastActivity, RunManager, applyEvent } from "../src/runs.ts";

test("applyEvent: a run that calls the implement skill mid-run is implementing (the factory gate then waits on it)", () => {
  const skill = (name: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: name } }] } }) as any;
  const meta = () => ({ toolCalls: 0, costUsd: 0, numTurns: 0 }) as any;
  for (const name of ["multirepo:implement", "implement"]) {
    const m = meta(); applyEvent(m, skill(name), true, 0, 0); assert.equal(m.implementing, true, name);
  }
  for (const name of ["multirepo:implement-review", "multirepo:fetch-ticket"]) {
    const m = meta(); applyEvent(m, skill(name), true, 0, 0); assert.equal(m.implementing, undefined, name);
  }
  const sub = meta(); applyEvent(sub, skill("multirepo:implement"), false, 0, 0);
  assert.equal(sub.implementing, undefined, "a subagent's call doesn't count");
  // The skill's args name the ticket: the Factory then ties the run to it, whatever it started as.
  const withArgs = meta();
  applyEvent(withArgs, { type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "multirepo:implement", args: "ENG-123 --auto" } }] } } as any, true, 0, 0);
  assert.equal(withArgs.implementingTicket, "ENG-123");
  assert.equal(meta().implementingTicket, undefined);
});

test("parseQuestion: {questions:[...]} with options", () => {
  const text = `I need a decision.\n<<QUESTION>>\n{"questions":[{"question":"Which DB?","header":"DB","multiSelect":false,"options":[{"label":"Postgres","description":"the usual"},{"label":"SQLite"}]}]}\n<</QUESTION>>`;
  const q = parseQuestion(text)!;
  assert.equal(q.length, 1);
  assert.equal(q[0].question, "Which DB?");
  assert.equal(q[0].header, "DB");
  assert.deepEqual(q[0].options.map((o) => o.label), ["Postgres", "SQLite"]);
  assert.equal(q[0].options[0].description, "the usual");
});

test("parseQuestion: a single question object inside a json fence", () => {
  const text = '<<QUESTION>>\n```json\n{"question":"Approve the plan?","options":["Yes","No"]}\n```\n<</QUESTION>>';
  const q = parseQuestion(text)!;
  assert.equal(q[0].question, "Approve the plan?");
  assert.deepEqual(q[0].options.map((o) => o.label), ["Yes", "No"]);
});

test("parseQuestion: unparseable body is still a free-text question", () => {
  const q = parseQuestion("Pick one.\n<<QUESTION>>\nWhich environment should I use?\n<</QUESTION>>")!;
  assert.equal(q.length, 1);
  assert.equal(q[0].question, "Which environment should I use?");
  assert.deepEqual(q[0].options, []);
});

test("parseQuestion: missing closing marker still counts", () => {
  const q = parseQuestion('<<QUESTION>>{"question":"Go ahead?","options":[{"label":"Yes"}]}')!;
  assert.equal(q[0].question, "Go ahead?");
});

test("parseQuestion: no marker is no question", () => {
  assert.equal(parseQuestion("All done."), null);
});

test("a marker mentioned in the answer isn't a question (or a watch), and doesn't cut the answer off", () => {
  // Claude explaining runs: the marker inline in backticks, and in a code sample.
  const inline = "Each turn is a fresh `claude -p`, so it ends a turn with a `<<QUESTION>>` block, which the page turns into buttons. A `<<WATCH>>` block works the same way for PRs.";
  assert.equal(parseQuestion(inline), null);
  assert.equal(parseWatch(inline), null);
  assert.equal(stripBlock(inline, "QUESTION"), inline);
  const sample = "The regex is:\n```ts\nconst QUESTION_RE = /<<QUESTION>>([\\s\\S]*?)/;\n<<QUESTION>>\n```\nThat's all.";
  assert.equal(parseQuestion(sample), null);
  assert.equal(stripBlock(sample, "QUESTION"), sample);
  // A real block after such a mention still counts, and only it is stripped.
  const both = `${inline}\n\nWhich next?\n<<QUESTION>>\n{"questions":[{"question":"Next?","options":["A","B"]}]}\n<</QUESTION>>`;
  assert.deepEqual(parseQuestion(both)!.map((q) => q.question), ["Next?"]);
  assert.equal(stripBlock(both, "QUESTION"), `${inline}\n\nWhich next?`);
  // Tilde fences and longer backtick spans are code too.
  const tilde = "Like this:\n~~~\n<<QUESTION>>\n~~~\nDone.";
  assert.equal(parseQuestion(tilde), null);
  assert.equal(stripBlock(tilde, "QUESTION"), tilde);
  const doubled = "Write ``<<QUESTION>>`` (or `` `<<WATCH>>` ``) to end a turn.";
  assert.equal(parseQuestion(doubled), null);
  assert.equal(parseWatch(doubled), null);
  // A fence closes only on its own character, at least as long: a ``` inside ~~~~ doesn't end it.
  assert.equal(parseQuestion("~~~~\n```\n<<QUESTION>>\n~~~~\n"), null);
  assert.deepEqual(parseQuestion('~~~\nx\n~~~\n<<QUESTION>>{"question":"Go?","options":["Yes"]}<</QUESTION>>')!.map((q) => q.question), ["Go?"]);
  // A lone backtick before the marker doesn't make it code.
  assert.equal(parseQuestion('It\'s ` odd.\n<<QUESTION>>{"question":"Go?","options":["Yes"]}<</QUESTION>>')![0].question, "Go?");
  // Indented at the start of a line is fine.
  assert.equal(parseQuestion('Pick.\n  <<QUESTION>>{"question":"Go?","options":["Yes"]}<</QUESTION>>')![0].question, "Go?");
});

test("toolLabel says what a call does", () => {
  assert.equal(toolLabel("Bash", { command: "npm ci", description: "Install deps" }), "Bash · Install deps");
  assert.equal(toolLabel("Bash", { command: "git status" }), "Bash · git status");
  assert.equal(toolLabel("Read", { file_path: "C:\\x\\y\\app.ts" }), "Read · app.ts");
  assert.equal(toolLabel("Grep", { pattern: "foo", path: "/src/api" }), 'Grep · "foo" in api');
  assert.equal(toolLabel("Skill", { skill: "commit", args: "-m x" }), "Skill · /commit -m x");
  assert.equal(toolLabel("Agent", { description: "Probe agent", prompt: "..." }), "Agent · Probe agent");
});

test("backgroundWarning: killed output file, unfinished task and schedule are reported", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-test-"));
  const killed = path.join(dir, "a.output");
  const fine = path.join(dir, "b.output");
  fs.writeFileSync(killed, "building...\n[killed]\n");
  fs.writeFileSync(fine, "done\n");
  const w = {
    outputFiles: new Set([killed, fine]),
    bgTasks: new Map([["t1", "Copilot review"]]),
    asyncAgents: new Map<string, string>(),
    schedules: ["CronCreate"],
  };
  const msg = backgroundWarning(w)!;
  assert.match(msg, /a\.output/);
  assert.doesNotMatch(msg, /b\.output/);
  assert.match(msg, /Copilot review/);
  assert.match(msg, /CronCreate/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("backgroundWarning: nothing backgrounded is no warning", () => {
  assert.equal(backgroundWarning({ outputFiles: new Set(), bgTasks: new Map(), asyncAgents: new Map(), schedules: [] }), null);
});

test("normaliseMeta fills multi-turn fields on old runs", () => {
  const m = normaliseMeta({ id: "x", status: "succeeded", permissionMode: "plan", startedAt: "2026-01-01T00:00:00Z" });
  assert.equal(m.turns, 1);
  assert.equal(m.planMode, true);
  assert.equal(m.question, null);
  assert.equal(m.warning, null);
  assert.equal(m.flagged, false);
});

test("lastActivity is the newest of start, turn start and finish", () => {
  assert.equal(lastActivity({ startedAt: "2026-01-01T00:00:00Z", turnStartedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T01:00:00Z" }), "2026-01-01T01:00:00Z");
  // Resumed: the new turn started after the previous turn's endedAt, which is still set.
  assert.equal(lastActivity({ startedAt: "2026-01-01T00:00:00Z", turnStartedAt: "2026-01-01T05:00:00Z", endedAt: "2026-01-01T01:00:00Z" }), "2026-01-01T05:00:00Z");
  assert.equal(lastActivity({ startedAt: "2026-01-01T00:00:00Z", turnStartedAt: null, endedAt: null }), "2026-01-01T00:00:00Z");
});

test("list() sorts by latest activity, not start time", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    const runs = new RunManager(dir);
    const write = (m: object) => fs.writeFileSync(path.join(dir, "runs", `${(m as any).id}.json`), JSON.stringify({ status: "succeeded", permissionMode: "auto", ...m }));
    write({ id: "old-long", startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T09:00:00Z" });
    write({ id: "newer", startedAt: "2026-01-01T06:00:00Z", endedAt: "2026-01-01T06:05:00Z" });
    write({ id: "old-resumed", status: "waiting", startedAt: "2026-01-01T01:00:00Z", turnStartedAt: "2026-01-01T10:00:00Z", endedAt: "2026-01-01T02:00:00Z" });
    assert.deepEqual(runs.list().map((r) => r.id), ["old-resumed", "old-long", "newer"]);
    // A run's Changes baselines live next to it; they aren't runs (they showed as an "undefined" row).
    fs.writeFileSync(path.join(dir, "runs", "newer.baselines.json"), JSON.stringify({ repos: {} }));
    fs.writeFileSync(path.join(dir, "runs", "stray.json"), JSON.stringify({ repos: {} }));
    fs.writeFileSync(path.join(dir, "runs", "copy.json"), JSON.stringify({ id: "newer", status: "succeeded", startedAt: "2026-01-01T06:00:00Z" }));
    assert.deepEqual(runs.list().map((r) => r.id), ["old-resumed", "old-long", "newer"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("setFlag persists; a verdict clears the flag, clearing the verdict doesn't", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    const runs = new RunManager(dir);
    fs.writeFileSync(path.join(dir, "runs", "r1.json"), JSON.stringify({ id: "r1", status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z", verdict: null }));
    assert.equal(runs.setFlag("r1", true).flagged, true);
    assert.equal(runs.get("r1")!.flagged, true);
    runs.setVerdict("r1", null);
    assert.equal(runs.get("r1")!.flagged, true);
    runs.setVerdict("r1", "good");
    assert.equal(runs.get("r1")!.flagged, false);
    assert.throws(() => runs.setFlag("missing", true), /Unknown run/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("list() is cached until a run is saved or a run file is added", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    const changed: string[] = [];
    const runs = new RunManager(dir, { onChange: (m) => changed.push(m.id) });
    const write = (id: string) => fs.writeFileSync(path.join(dir, "runs", `${id}.json`), JSON.stringify({ id, status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z" }));
    write("r1");
    assert.deepEqual(runs.list().map((r) => r.id), ["r1"]);
    write("r2"); // a new file: seen by name, without waiting for the cache to expire
    assert.equal(runs.list().length, 2);
    runs.list()[0].label = "edited by a caller"; // callers get copies
    assert.notEqual(runs.list()[0].label, "edited by a caller");
    runs.setFlag("r1", true); // a save drops the cache and says so
    assert.equal(runs.list().find((r) => r.id === "r1")!.flagged, true);
    assert.deepEqual(changed, ["r1"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("subscribe() numbers events and skips the ones before Last-Event-ID", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    const runs = new RunManager(dir);
    fs.writeFileSync(path.join(dir, "runs", "r1.json"), JSON.stringify({ id: "r1", status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z" }));
    fs.writeFileSync(path.join(dir, "runs", "r1.events.jsonl"), ["a", "b", "c"].map((uuid) => JSON.stringify({ type: "human", uuid })).join("\n") + "\n");
    const sent = (after?: number) => {
      const res = Object.assign(new EventEmitter(), { chunks: [] as string[], write(s: string) { this.chunks.push(s); return true; } });
      runs.subscribe("r1", res as any, after);
      return res.chunks.filter((c: string) => c.includes("event: event\n")).map((c: string) => [c.match(/^id: (\d+)/)![1], JSON.parse(c.split("\ndata: ")[1]).uuid].join(":"));
    };
    assert.deepEqual(sent(), ["0:a", "1:b", "2:c"]);
    assert.deepEqual(sent(1), ["2:c"]);
    assert.deepEqual(sent(2), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("onEvent: each appended event with its index, the same ids subscribe() replays, on a file from before this process", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "runs", "r1.json"), JSON.stringify({ id: "r1", status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z" }));
    // Written by an earlier process: a blank line and an unreadable one, which subscribe() skips too.
    fs.writeFileSync(path.join(dir, "runs", "r1.events.jsonl"), [JSON.stringify({ type: "human", uuid: "a" }), "", "{not json", JSON.stringify({ type: "human", uuid: "b" })].join("\n") + "\n");
    const seen: string[] = [];
    const runs = new RunManager(dir, { onEvent: (m, ev, i) => seen.push(`${i}:${(ev as any).uuid}:${m.id}`) });
    const append = (uuid: string) => (runs as any)._append(runs.get("r1"), { type: "human", uuid });
    append("c");
    append("d");
    // A subscriber in between: its count and onEvent's agree.
    const res = Object.assign(new EventEmitter(), { chunks: [] as string[], write(s: string) { this.chunks.push(s); return true; } });
    runs.subscribe("r1", res as any);
    append("e");
    assert.deepEqual(seen, ["2:c:r1", "3:d:r1", "4:e:r1"]);
    const ids = res.chunks.filter((c: string) => c.includes("event: event\n")).map((c: string) => [c.match(/^id: (\d+)/)![1], JSON.parse(c.split("\ndata: ")[1]).uuid].join(":"));
    assert.deepEqual(ids, ["0:a", "1:b", "2:c", "3:d", "4:e"]);

    // A throwing hook doesn't stop the write.
    const loud = new RunManager(dir, { onEvent: () => { throw new Error("boom"); } });
    (loud as any)._append(loud.get("r1"), { type: "human", uuid: "f" });
    assert.equal((loud.events("r1").at(-1) as any).uuid, "f");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("onEvent: a last line cut short (no newline) stays its own unreadable line, so the next event's index is its subscribe id", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "runs", "r1.json"), JSON.stringify({ id: "r1", status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z" }));
    // A crash mid-write: the last line is cut off, with no newline after it.
    fs.writeFileSync(path.join(dir, "runs", "r1.events.jsonl"), [JSON.stringify({ type: "human", uuid: "a" }), JSON.stringify({ type: "human", uuid: "b" }), '{"type":"assis'].join("\n"));
    const seen: string[] = [];
    const runs = new RunManager(dir, { onEvent: (_m, ev, i) => seen.push(`${i}:${(ev as any).uuid}`) });
    (runs as any)._append(runs.get("r1"), { type: "human", uuid: "c" });
    assert.deepEqual(seen, ["2:c"]);
    const res = Object.assign(new EventEmitter(), { chunks: [] as string[], write(s: string) { this.chunks.push(s); return true; } });
    runs.subscribe("r1", res as any);
    const ids = res.chunks.filter((c: string) => c.includes("event: event\n")).map((c: string) => [c.match(/^id: (\d+)/)![1], JSON.parse(c.split("\ndata: ")[1]).uuid].join(":"));
    assert.deepEqual(ids, ["0:a", "1:b", "2:c"]);
    assert.equal(fs.readFileSync(path.join(dir, "runs", "r1.events.jsonl"), "utf-8").split("\n").length, 5, "the cut line, then c on a line of its own");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("applyEvent: MCP tools in a result's permission_denials are kept for the turn; other refusals aren't", () => {
  const m = { toolCalls: 0, costUsd: 0, numTurns: 0 } as any;
  const result = (denials: unknown) => ({ type: "result", subtype: "success", result: "done", permission_denials: denials }) as any;
  applyEvent(m, result([]), true, 0, 0);
  assert.equal(m.deniedTools, undefined);
  applyEvent(m, result([{ tool_name: "mcp__claude_ai_Slack__slack_read_channel", tool_use_id: "t1", tool_input: {} }, { tool_name: "Bash", tool_use_id: "t2", tool_input: { command: "rm -rf /" } }]), true, 0, 0);
  assert.deepEqual(m.deniedTools, ["mcp__claude_ai_Slack__slack_read_channel"]);
  // A later result in the same turn adds to the list instead of replacing it.
  applyEvent(m, result([{ tool_name: "mcp__claude_ai_Atlassian__getJiraIssue" }, { tool_name: "mcp__claude_ai_Slack__slack_read_channel" }, { tool_name: "mcp__bad name" }, null]), true, 0, 0);
  assert.deepEqual(m.deniedTools, ["mcp__claude_ai_Slack__slack_read_channel", "mcp__claude_ai_Atlassian__getJiraIssue"]);
  applyEvent(m, result("nope"), true, 0, 0);
  assert.equal(m.deniedTools.length, 2);
});

test("subscribe() replays a big run over several turns: saved events first and in order, then meta, then what was appended meanwhile", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "runs", "r1.json"), JSON.stringify({ id: "r1", status: "running", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z" }));
    // ~2 MB: more than one slice. A blank line and an unreadable one take no id.
    const pad = "x".repeat(20_000);
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) lines.push(JSON.stringify({ type: "human", uuid: "e" + i, pad }));
    lines.splice(50, 0, "", "{not json");
    fs.writeFileSync(path.join(dir, "runs", "r1.events.jsonl"), lines.join("\n") + "\n");
    const runs = new RunManager(dir);
    const open = (after?: number) => {
      const res = Object.assign(new EventEmitter(), { chunks: [] as string[], write(s: string) { this.chunks.push(s); return true; } });
      runs.subscribe("r1", res as any, after);
      return res;
    };
    const frames = (res: { chunks: string[] }) => res.chunks.join("").split("\n\n").filter(Boolean).map((f) => {
      if (f.startsWith("event: meta")) return "meta";
      return f.match(/^id: (\d+)/)![1] + ":" + JSON.parse(f.split("\ndata: ")[1]).uuid;
    });
    const all = open(), tail = open(97);
    assert.ok(!frames(all).includes("meta"), "the replay isn't over when subscribe() returns");
    // Appended while both replays are going: it follows the saved events and the meta.
    (runs as any)._append(runs.get("r1"), { type: "human", uuid: "live" });
    const gone = open();
    gone.emit("close"); // a reader that left mid-replay gets nothing more
    const sentToGone = gone.chunks.length;
    for (let i = 0; i < 200 && !(frames(all).includes("meta") && frames(tail).includes("meta")); i++) await new Promise((r) => setImmediate(r));
    assert.deepEqual(frames(all), [...Array.from({ length: 100 }, (_, i) => `${i}:e${i}`), "meta", "100:live"]);
    assert.deepEqual(frames(tail), ["98:e98", "99:e99", "meta", "100:live"]);
    assert.equal(gone.chunks.length, sentToGone);
    // Live from here on: straight through.
    (runs as any)._append(runs.get("r1"), { type: "human", uuid: "later" });
    assert.equal(frames(all).at(-1), "101:later");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("subscribe() waits for a reader that has fallen behind", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    fs.mkdirSync(path.join(dir, "runs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "runs", "r1.json"), JSON.stringify({ id: "r1", status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z" }));
    const pad = "x".repeat(20_000);
    fs.writeFileSync(path.join(dir, "runs", "r1.events.jsonl"), Array.from({ length: 100 }, (_, i) => JSON.stringify({ type: "human", uuid: "e" + i, pad })).join("\n") + "\n");
    const runs = new RunManager(dir);
    const res = Object.assign(new EventEmitter(), { chunks: [] as string[], write(s: string) { this.chunks.push(s); return false; } });
    runs.subscribe("r1", res as any);
    const first = res.chunks.length;
    assert.ok(first > 0 && first < 100, "one slice");
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(res.chunks.length, first, "then nothing until the reader drains");
    while (!res.chunks.join("").includes("event: meta")) { res.emit("drain"); await new Promise((r) => setImmediate(r)); }
    assert.equal(res.chunks.join("").split("event: event\n").length - 1, 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("delete() removes a run's files and its attachments folder; a running or unknown run is skipped", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    const filesRoot = path.join(dir, "attachments");
    const runs = new RunManager(dir, { attachments: { runDir: (id: string) => path.join(filesRoot, id) } as any });
    const write = (m: object) => fs.writeFileSync(path.join(dir, "runs", `${(m as any).id}.json`), JSON.stringify({ status: "succeeded", permissionMode: "auto", startedAt: "2026-01-01T00:00:00Z", ...m }));
    write({ id: "done" });
    fs.writeFileSync(path.join(dir, "runs", "done.events.jsonl"), "{}\n");
    fs.writeFileSync(path.join(dir, "runs", "done.baselines.json"), "{}");
    fs.mkdirSync(path.join(filesRoot, "done", "outputs"), { recursive: true });
    write({ id: "busy" });
    runs.live.set("busy", {} as any);
    write({ id: "keep" });
    const { deleted, skipped } = runs.delete(["done", "busy", "nope", "done"]);
    assert.deepEqual(deleted.map((r) => r.id), ["done"]);
    assert.deepEqual(skipped.map((s) => s.id), ["busy", "nope"]);
    assert.deepEqual(fs.readdirSync(path.join(dir, "runs")).sort(), ["busy.json", "keep.json"]);
    assert.equal(fs.existsSync(path.join(filesRoot, "done")), false);
    assert.deepEqual(runs.list().map((r) => r.id).sort(), ["busy", "keep"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("olderThan() goes by last activity and keeps flagged runs and ones still watching", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-runs-"));
  try {
    const runs = new RunManager(dir);
    const write = (m: object) => fs.writeFileSync(path.join(dir, "runs", `${(m as any).id}.json`), JSON.stringify({ status: "succeeded", permissionMode: "auto", ...m }));
    const now = Date.parse("2026-12-16T00:00:00Z");
    const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString();
    write({ id: "old", startedAt: daysAgo(60), endedAt: daysAgo(59) });
    write({ id: "old-replied", startedAt: daysAgo(60), turnStartedAt: daysAgo(2), endedAt: daysAgo(2) });
    write({ id: "old-flagged", startedAt: daysAgo(60), endedAt: daysAgo(59), flagged: true });
    write({ id: "old-watching", startedAt: daysAgo(60), endedAt: daysAgo(59), watch: { kind: "github-pr", endedAt: null } });
    write({ id: "old-watch-done", startedAt: daysAgo(60), endedAt: daysAgo(59), watch: { kind: "github-pr", endedAt: daysAgo(40) } });
    write({ id: "recent", startedAt: daysAgo(3), endedAt: daysAgo(3) });
    assert.deepEqual(runs.olderThan(30, now).map((r) => r.id).sort(), ["old", "old-watch-done"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
