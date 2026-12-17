// Bots: checking and storing them (yours vs the team's), the prompt a bot run gets, routines as a
// bot's schedules, and which turns count as a person's (a bot creates routines on its own only
// from those) through the real RunManager with a fake claude.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RunMeta } from "../../shared/api.ts";
import { BUILT_IN_BOT_ICONS, Bots, ICON_MAX_BYTES, autoCreatesRoutine, botId, botPrompt, botTag, builderPrompt, checkBot, iconKind, iconPrompt, sanitizeSvg, sharePrompt, svgFromAnswer } from "../src/bots.ts";
import { Routines, checkRoutine } from "../src/routines.ts";
import { RunManager, applyBotBlock, applyRoutineBlock, drainable } from "../src/runs.ts";
import { agentOf } from "../src/agents/index.ts";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-bots-"));
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

const good = { id: "jira-watch", name: "Jira watch", instructions: "Check Jira for me." };

// ------------------------------------------------------------ checking

test("checkBot: tidies a good bot and says what's wrong with a bad one", () => {
  assert.deepEqual(checkBot({ ...good, extra: 1, color: "#AABBCC", planMode: false, description: " ", icon: "issues" }),
    { id: "jira-watch", name: "Jira watch", color: "#aabbcc", instructions: "Check Jira for me.", icon: "issues" });
  assert.equal(checkBot(good).color, "#6366f1", "a default color");
  assert.deepEqual(checkBot({ ...good, agent: "claude", model: "local/qwen3:8b", effort: "high", workspace: "main", permissionMode: "acceptEdits", planMode: true }),
    { ...good, color: "#6366f1", agent: "claude", model: "local/qwen3:8b", effort: "high", workspace: "main", permissionMode: "acceptEdits", planMode: true });
  assert.equal(checkBot({ ...good, agent: "codex", effort: "none" }).effort, "none", "Codex takes its own efforts");
  const bad: [any, RegExp][] = [
    [{ ...good, id: "Bad Id" }, /id/],
    [{ ...good, name: "" }, /name/],
    [{ ...good, name: "x".repeat(41) }, /longer than 40/],
    [{ ...good, instructions: "  " }, /instructions are empty/],
    [{ ...good, color: "red" }, /isn't a color/],
    [{ ...good, icon: "<svg>" }, /Unknown icon/],
    [{ ...good, agent: "gpt" }, /Unknown agent/],
    [{ ...good, model: "--bare" }, /Invalid model/],
    [{ ...good, agent: "copilot", model: "local/qwen3:8b" }, /run on Claude Code/],
    [{ ...good, effort: "none" }, /Unknown effort/],
    [{ ...good, permissionMode: "bypassPermissions" }, /Unsupported permission mode/],
  ];
  for (const [input, re] of bad) assert.throws(() => checkBot(input), re, JSON.stringify(input));
  assert.equal(botId("  Jira Watcher! "), "jira-watcher");
  assert.equal(botId("!!"), "bot");
});

// ------------------------------------------------------------ storing

function store() {
  const dir = fs.mkdtempSync(path.join(TMP, "store-"));
  return new Bots({ teamDir: path.join(dir, "team"), personalDir: path.join(dir, "ledger") });
}
function teamBot(bots: Bots, id: string, json: unknown, instructions = "Team work.") {
  fs.mkdirSync(path.join(bots.teamDir, id), { recursive: true });
  fs.writeFileSync(path.join(bots.teamDir, id, "bot.json"), typeof json === "string" ? json : JSON.stringify(json));
  fs.writeFileSync(path.join(bots.teamDir, id, "instructions.md"), instructions);
}

test("Bots: yours are saved as bot.json + instructions.md; a new name never takes an existing id", () => {
  const bots = store();
  const a = bots.save({ name: "Jira watch", color: "#112233", instructions: "Check Jira.\r\nThen report." });
  assert.equal(a.id, "jira-watch");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(bots.personalDir, "jira-watch", "bot.json"), "utf-8")), { name: "Jira watch", color: "#112233" });
  assert.equal(fs.readFileSync(path.join(bots.personalDir, "jira-watch", "instructions.md"), "utf-8"), "Check Jira.\nThen report.\n");
  teamBot(bots, "pr-sheriff", { name: "PR sheriff" });
  assert.equal(bots.save({ name: "Jira watch", color: "", instructions: "x" }).id, "jira-watch-2");
  assert.equal(bots.save({ name: "PR sheriff", color: "", instructions: "x" }).id, "pr-sheriff-2", "not a team bot's id");
  // Replace keeps the id; one that isn't yours can't be replaced.
  assert.equal(bots.save({ id: "jira-watch", name: "Jira watcher", color: "", instructions: "y" }).name, "Jira watcher");
  assert.throws(() => bots.save({ id: "nope", name: "n", color: "", instructions: "y" }), /No bot nope/);
  assert.deepEqual(bots.view().map((b) => [b.id, b.source]), [["pr-sheriff", "team"], ["jira-watch", "personal"], ["jira-watch-2", "personal"], ["pr-sheriff-2", "personal"]]);
});

test("Bots: team bots are read-only here, a broken one shows its problem, and memory is always in the ledger", () => {
  const bots = store();
  teamBot(bots, "pr-sheriff", { name: "PR sheriff", color: "#00ff00", model: "sonnet" });
  teamBot(bots, "broken", "{ not json");
  teamBot(bots, "no-words", { name: "No words" }, "");
  const sheriff = bots.get("pr-sheriff")!;
  assert.equal(sheriff.source, "team");
  assert.equal(sheriff.problem, null);
  assert.equal(sheriff.bot.model, "sonnet");
  assert.match(bots.get("broken")!.problem!, /isn't valid JSON/);
  assert.match(bots.get("no-words")!.problem!, /instructions are empty/);
  assert.throws(() => bots.save({ id: "pr-sheriff", name: "x", color: "", instructions: "y" }), /pull request/);
  assert.throws(() => bots.remove("pr-sheriff"), /pull request/);
  // A team bot's memory folder in the ledger isn't one of your bots.
  assert.equal(bots.memoryFile("pr-sheriff"), path.join(bots.personalDir, "pr-sheriff", "memory.md"));
  fs.mkdirSync(path.dirname(bots.memoryFile("pr-sheriff")), { recursive: true });
  fs.writeFileSync(bots.memoryFile("pr-sheriff"), "Handled PR #12.");
  assert.equal(bots.view().filter((b) => b.id === "pr-sheriff").length, 1);
  assert.equal(bots.view().find((b) => b.id === "pr-sheriff")!.memoryBytes, 15);
  bots.clearMemory("pr-sheriff");
  assert.equal(bots.memoryBytes("pr-sheriff"), 0);
  // Your own: removed with its memory; ids that aren't ids find nothing.
  bots.save({ name: "Mine", color: "", instructions: "x" });
  bots.remove("mine");
  assert.equal(bots.get("mine"), null);
  assert.equal(bots.get("../team/pr-sheriff"), null);
  assert.throws(() => bots.remove("../x"), /No bot/);
});

test("botPrompt: the bot's name, instructions and memory file, and how to add a schedule", () => {
  const text = botPrompt(checkBot({ ...good, description: "watches KREDIT" }), "C:\\ws\\.claude\\ledger\\bots\\jira-watch\\memory.md");
  assert.match(text, /dashboard bot "Jira watch" \(watches KREDIT\)/);
  assert.match(text, /<bot-instructions>\nCheck Jira for me\.\n<\/bot-instructions>/);
  assert.match(text, /C:\/ws\/\.claude\/ledger\/bots\/jira-watch\/memory\.md/);
  assert.match(text, /<<ROUTINE>>/);
});

// ------------------------------------------------------------ icons

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

test("sanitizeSvg: keeps the drawing, takes out what could run or load something", () => {
  const evil = `<?xml version="1.0"?><!-- hi --><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24" onload="alert(1)">
    <script>alert(2)</script><style>@import url(https://x.test/a.css)</style>
    <foreignObject><div>x</div></foreignObject>
    <a href="javascript:alert(3)"><circle r="9"/></a>
    <path d="M1 1h4" onclick='go()' stroke="#fff" style="fill:url(https://x.test/s)"/>
    <s:style xmlns:s="http://www.w3.org/2000/svg">@import url(https://x.test/ns.css)</s:style>
    <use href="#p"/><use q:href="https://x.test/q" xmlns:q="http://www.w3.org/1999/xlink"/><use xlink:href="https://x.test/x"/>
    <image xlink:href="https://x.test/t.png"/><rect fill="url(https://x.test/f)" width="2" height="2"/><rect fill="url(#grad)" width="3" height="3"/>
    <linearGradient id="grad"><stop offset="0" stop-color="#fff"/></linearGradient>
    <title>Icon &amp; more</title>
  </svg>trailing<script>alert(4)</script>`;
  const out = sanitizeSvg(evil);
  assert.ok(out.startsWith("<svg") && out.endsWith("</svg>"), out);
  for (const bad of ["<script", "alert", "<style", "s:style", "@import", "foreignObject", "onload", "onclick", "javascript:", "x.test", "<!--", "trailing", "<?xml", "<a", "<image", "q:href", "style="]) {
    assert.ok(!out.includes(bad), `${bad} in ${out}`);
  }
  for (const good of ['d="M1 1h4"', 'stroke="#fff"', 'href="#p"', 'viewBox="0 0 24 24"', 'fill="url(#grad)"', "<linearGradient", "</linearGradient>", 'stop-color="#fff"', "<title>Icon &amp; more</title>", 'xmlns="http://www.w3.org/2000/svg"']) {
    assert.ok(out.includes(good), `${good} missing from ${out}`);
  }
  // A link to an outside rect is dropped, the rect itself stays (it draws nothing harmful).
  assert.match(out, /<rect width="2" height="2"\/>/);
  assert.throws(() => sanitizeSvg("<html>nope</html>"), /isn't an SVG/);
  assert.throws(() => sanitizeSvg("<s:svg xmlns:s='http://www.w3.org/2000/svg'></s:svg>"), /isn't an SVG/);
});

test("iconKind reads the bytes, not the name; svgFromAnswer finds the SVG in Claude's answer", () => {
  assert.equal(iconKind(PNG), "png");
  assert.equal(iconKind(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")])), "webp");
  assert.equal(iconKind(Buffer.from('<svg viewBox="0 0 24 24"></svg>')), "svg");
  assert.equal(iconKind(Buffer.from("GIF89a....")), null);
  assert.equal(svgFromAnswer('Here you go:\n```svg\n<svg viewBox="0 0 24 24"><path d="M2 2"/></svg>\n```'), '<svg viewBox="0 0 24 24"><path d="M2 2"/></svg>');
  assert.throws(() => svgFromAnswer("I can't draw."), /didn't answer with an SVG/);
  const prompt = iconPrompt({ name: "Jira watch", description: "Items waiting on me", instructions: "Check Jira." });
  assert.match(prompt, /"Jira watch"/);
  assert.match(prompt, /Items waiting on me\nCheck Jira\./);
  assert.match(prompt, /stroke="#ffffff"/);
});

test("Bots icons: yours take an image (SVGs sanitised), the team's are read-only, and the view links it", () => {
  const bots = store();
  bots.save({ name: "Jira watch", color: "", instructions: "x" });
  assert.equal(bots.view()[0].iconUrl, null);
  bots.setIcon("jira-watch", PNG);
  assert.match(bots.view()[0].iconUrl!, /^\/api\/bots\/jira-watch\/icon\?v=\d+$/);
  assert.equal(bots.iconFile("jira-watch")!.type, "image/png");
  // A new one replaces it, whatever its kind; an SVG is stored sanitised.
  bots.setIcon("jira-watch", Buffer.from('<svg viewBox="0 0 24 24" onload="x()"><path d="M1 1"/></svg>'));
  const icon = bots.iconFile("jira-watch")!;
  assert.equal(icon.type, "image/svg+xml");
  assert.ok(!fs.existsSync(path.join(bots.personalDir, "jira-watch", "icon.png")));
  assert.ok(!fs.readFileSync(icon.file, "utf-8").includes("onload"));
  assert.throws(() => bots.setIcon("jira-watch", Buffer.from("GIF89a")), /PNG, WebP or SVG/);
  assert.throws(() => bots.setIcon("jira-watch", Buffer.concat([PNG, Buffer.alloc(ICON_MAX_BYTES)])), /up to 256 KB/);
  assert.throws(() => bots.setIcon("nope", PNG), /No bot nope/);
  bots.removeIcon("jira-watch");
  assert.equal(bots.iconFile("jira-watch"), null);
  // A team bot's icon comes from its folder (through a PR).
  teamBot(bots, "pr-sheriff", { name: "PR sheriff" });
  fs.writeFileSync(path.join(bots.teamDir, "pr-sheriff", "icon.webp"), Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]));
  assert.equal(bots.iconFile("pr-sheriff")!.type, "image/webp");
  assert.throws(() => bots.setIcon("pr-sheriff", PNG), /pull request/);
  assert.throws(() => bots.removeIcon("pr-sheriff"), /pull request/);
});

// ------------------------------------------------------------ schedules

test("routines: a bot's schedule takes Copilot and Codex efforts (the launch checks them against the bot's agent)", () => {
  assert.equal(checkRoutine({ id: "a", prompt: "x", every: "1h", bot: "codex-bot", effort: "none" }).effort, "none");
  assert.equal(checkRoutine({ id: "a", prompt: "x", every: "1h", bot: "codex-bot", effort: "ultra" }).effort, "ultra");
  assert.throws(() => checkRoutine({ id: "a", prompt: "x", every: "1h", effort: "none" }), /Unknown effort/, "not without a bot");
  const meta = { workspace: "main", botId: "codex-bot", routineProposal: null } as unknown as RunMeta;
  applyRoutineBlock(meta, '<<ROUTINE>>{"label":"Deep","prompt":"x","at":"09:00","effort":"ultra"}<</ROUTINE>>');
  assert.equal(meta.routineProposal!.error, null);
});

test("routines: `bot` makes one a bot's schedule; a gone bot's routine shows a problem instead of firing", () => {
  assert.equal(checkRoutine({ id: "a", prompt: "x", every: "1h", bot: "jira-watch" }).bot, "jira-watch");
  assert.throws(() => checkRoutine({ id: "a", prompt: "x", every: "1h", bot: "Not A Bot" }), /Unknown bot/);
  const dir = fs.mkdtempSync(path.join(TMP, "routines-"));
  const routines = new Routines(path.join(dir, "routines.json"), () => ({ routines: [], presets: [] }));
  routines.save({ label: "Waiting on me", prompt: "Check.", every: "1h", bot: "jira-watch" });
  routines.save({ label: "Gone", prompt: "Check.", every: "1h", bot: "old-bot" });
  routines.botExists = (id) => id === "jira-watch";
  assert.deepEqual(routines.list().map((r) => [r.routine.id, r.problem]), [["waiting-on-me", null], ["gone", "The bot old-bot doesn't exist any more."]]);
});

test("applyRoutineBlock in a bot's run: the routine is the bot's, and the bot's own model and workspace apply when it fires", () => {
  const meta = { workspace: "main", model: "opus", effort: "medium", botId: "jira-watch", routineProposal: null } as unknown as RunMeta;
  applyRoutineBlock(meta, '<<ROUTINE>>{"label":"Waiting on me","prompt":"Check Jira.","every":"1h","between":"08:00-18:00","days":"weekdays","bot":"other"}<</ROUTINE>>');
  assert.deepEqual(meta.routineProposal!.routine, { label: "Waiting on me", prompt: "Check Jira.", every: "1h", between: "08:00-18:00", days: "weekdays", bot: "jira-watch" });
  applyRoutineBlock(meta, '<<ROUTINE>>{"label":"Fast","prompt":"x","at":"09:00","model":"haiku"}<</ROUTINE>>');
  assert.equal((meta.routineProposal!.routine as { model?: string }).model, "haiku", "the block's own choice still wins");
});

test("autoCreatesRoutine: only a bot's routine, proposed in a turn a person started", () => {
  const T = "2026-12-15T10:00:00.000Z";
  const proposal = { routine: { prompt: "x", every: "1h" }, proposedAt: "2026-12-15T10:05:00.000Z", error: null, routineId: null };
  const base = { botId: "jira-watch", routineProposal: proposal, turnStartedAt: T } as any;
  assert.equal(autoCreatesRoutine(base), true);
  assert.equal(autoCreatesRoutine({ ...base, botId: undefined }), false, "not a bot's run: Create on the run page");
  assert.equal(autoCreatesRoutine({ ...base, turnAutomatic: true }), false, "a routine's or a watch's turn");
  assert.equal(autoCreatesRoutine({ ...base, autonomous: true }), false);
  assert.equal(autoCreatesRoutine({ ...base, routineProposal: { ...proposal, error: "bad" } }), false);
  assert.equal(autoCreatesRoutine({ ...base, routineProposal: { ...proposal, routineId: "done" } }), false, "already created");
  assert.equal(autoCreatesRoutine({ ...base, routineProposal: { ...proposal, proposedAt: "2026-12-15T09:00:00.000Z" } }), false, "an earlier turn's");
  assert.equal(autoCreatesRoutine({ ...base, routineProposal: null }), false);
  assert.equal(autoCreatesRoutine({ ...base, botTagOnly: true }), false, "only tagged (factory intake): not the bot's, so only proposed");
});

test("botTag: factory intake's bot tags the run when this dashboard has it; otherwise no tag and a warning", () => {
  const has = (id: string) => id === "factory-bot";
  assert.deepEqual(botTag("factory-bot", has), { botId: "factory-bot", warning: null });
  const missing = botTag("someone-elses", has);
  assert.equal(missing.botId, undefined);
  assert.match(missing.warning!, /no bot someone-elses on this dashboard; the run isn't tagged/);
  assert.deepEqual(botTag(null, has), { botId: undefined, warning: null });
  assert.deepEqual(botTag(undefined, has), { botId: undefined, warning: null });
});

test("applyRoutineBlock in a run only tagged with a bot: an ordinary routine, from the run's own settings", () => {
  const meta = { workspace: "main", model: "opus", effort: "medium", botId: "factory-bot", botTagOnly: true, routineProposal: null } as unknown as RunMeta;
  applyRoutineBlock(meta, '<<ROUTINE>>{"label":"Nightly","prompt":"x","at":"02:00"}<</ROUTINE>>');
  const routine = meta.routineProposal!.routine as { bot?: string; workspace?: string; model?: string; effort?: string };
  assert.equal(routine.bot, undefined, "not the bot's schedule");
  assert.deepEqual([routine.workspace, routine.model, routine.effort], ["main", "opus", "medium"]);
});

test("a run started with a tag keeps botTagOnly; without a bot id there's nothing to mark", async () => {
  const ledger = fs.mkdtempSync(path.join(TMP, "ledger-"));
  const runs = new RunManager(ledger);
  const tagged = await settled(runs, runs.start({ prompt: "hi", cwd: ledger, botId: "factory-bot", botTagOnly: true }).id);
  assert.equal(tagged.botId, "factory-bot");
  assert.equal(tagged.botTagOnly, true);
  assert.equal(tagged.extraPrompt, null, "no bot prompt or memory with a tag");
  const plain = await settled(runs, runs.start({ prompt: "hi", cwd: ledger, botTagOnly: true }).id);
  assert.equal(plain.botTagOnly, undefined);
});

// ------------------------------------------------------------ runs as a bot

// The command line is recorded where it's built (a Windows .cmd shim can't pass multi-line rules through cmd.exe).
const FAKE = `
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: process.env.FAKE_RESULT || "done", total_cost_usd: 0, num_turns: 1 }));
`;

before(() => {
  const bin = path.join(TMP, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "fake-claude.mjs"), FAKE);
  const file = process.platform === "win32" ? path.join(bin, "claude.cmd") : path.join(bin, "claude");
  if (process.platform === "win32") fs.writeFileSync(file, `@"${process.execPath}" "%~dp0fake-claude.mjs" %*\r\n`);
  else fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-claude.mjs" "$@"\n`, { mode: 0o755 });
  process.env.DASHBOARD_CLAUDE_BIN = file;
});

function settled(runs: RunManager, id: string, ms = 15000): Promise<RunMeta> {
  const end = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const tick = () => {
      const m = runs.get(id);
      if (m && !runs.live.has(id) && m.status === "succeeded" && !drainable(m)) return resolve(m);
      if (Date.now() > end) return reject(new Error(`run ${id} still ${m && m.status}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

test("a bot run: its prompt and memory folder reach the CLI every turn, and turnAutomatic says who started each turn", async () => {
  const ledger = fs.mkdtempSync(path.join(TMP, "ledger-"));
  const memDir = path.join(ledger, "bots", "jira-watch");
  fs.mkdirSync(memDir, { recursive: true });
  const claude = agentOf("claude");
  const built: string[][] = [];
  const turnArgs = claude.turnArgs.bind(claude);
  claude.turnArgs = (t) => { const a = turnArgs(t); built.push(a); return a; };
  after(() => { claude.turnArgs = turnArgs; });
  const runs = new RunManager(ledger);
  const extraPrompt = botPrompt(checkBot(good), path.join(memDir, "memory.md"));
  // Fired by a routine: automatic.
  let m = runs.start({ prompt: "Check.", cwd: ledger, botId: "jira-watch", extraPrompt, addDirs: [memDir], trigger: "routine:waiting-on-me", automatic: true });
  m = await settled(runs, m.id);
  assert.equal(m.botId, "jira-watch");
  assert.equal(m.turnAutomatic, true);
  // A person replies: their turn.
  runs.reply(m.id, "Also look at KREDIT-1.");
  m = await settled(runs, m.id);
  assert.equal(m.turnAutomatic, undefined);
  // A watch's wake-up: automatic again.
  runs.reply(m.id, "Wake-up 1.", { automatic: true });
  m = await settled(runs, m.id);
  assert.equal(m.turnAutomatic, true);
  assert.equal(built.length, 3);
  for (const a of built) {
    assert.match(a[a.indexOf("--append-system-prompt") + 1], /<bot-instructions>\nCheck Jira for me\./);
    assert.ok(a.some((x, i) => a[i - 1] === "--add-dir" && x === memDir), "the memory folder is writable every turn");
  }
});

// ------------------------------------------------------------ Build with Claude and Share to team

test("applyBotBlock: a valid block becomes a proposal checked as it will be saved; nothing else is written", () => {
  const meta = { id: "r1" } as RunMeta;
  applyBotBlock(meta, 'Here it is.\n<<BOT>>\n```json\n{"name":"Jira watch","color":"#0EA5E9","icon":"issues","planMode":true,"instructions":"Check Jira.","junk":1}\n```\n<</BOT>>', new Date("2026-12-16T10:00:00Z"));
  assert.equal(meta.botProposal!.error, null);
  assert.equal(meta.botProposal!.botId, null);
  assert.equal(meta.botProposal!.proposedAt, "2026-12-16T10:00:00.000Z");
  assert.deepEqual(meta.botProposal!.bot, { name: "Jira watch", color: "#0ea5e9", icon: "issues", planMode: true, instructions: "Check Jira." });
});

test("applyBotBlock: a bad block says why, and no block leaves the last proposal alone", () => {
  const meta = { id: "r2" } as RunMeta;
  applyBotBlock(meta, '<<BOT>>{"name":"No job"}<</BOT>>');
  assert.match(meta.botProposal!.error!, /instructions are empty/);
  assert.equal(meta.botProposal!.bot.name, "No job");
  applyBotBlock(meta, "<<BOT>>not json<</BOT>>");
  assert.match(meta.botProposal!.error!, /isn't valid JSON/);
  const before = meta.botProposal;
  applyBotBlock(meta, "Just talking, no block.");
  assert.equal(meta.botProposal, before);
  // A block shown as an example inside code isn't one.
  const quiet = { id: "r3" } as RunMeta;
  applyBotBlock(quiet, 'Like this:\n```\n<<BOT>>{"name":"x","instructions":"y"}<</BOT>>\n```');
  assert.equal(quiet.botProposal, undefined);
});

test("a builder turn: markers quoted in the proposed bot's instructions aren't this turn's question, watch or routine", async () => {
  const ledger = fs.mkdtempSync(path.join(TMP, "ledger-"));
  const runs = new RunManager(ledger);
  const instructions = "End by asking with <<QUESTION>>{\"questions\":[]}<</QUESTION>>, schedule with <<ROUTINE>>{\"label\":\"x\",\"prompt\":\"y\",\"every\":\"1h\"}<</ROUTINE>> and watch with <<WATCH>>{\"every\":\"30m\",\"prompt\":\"z\"}<</WATCH>>.";
  process.env.FAKE_RESULT = "Here it is.\n<<BOT>>" + JSON.stringify({ name: "Asker", instructions }) + "<</BOT>>";
  after(() => { delete process.env.FAKE_RESULT; });
  let m = runs.start({ prompt: "Make me a bot.", cwd: ledger });
  m = await settled(runs, m.id);
  delete process.env.FAKE_RESULT;
  assert.equal(m.status, "succeeded", "not waiting on the bot's own question");
  assert.equal(m.question ?? null, null);
  assert.equal(m.routineProposal ?? null, null);
  assert.equal(m.watch ?? null, null);
  assert.equal(m.botProposal!.error, null);
  assert.equal(m.botProposal!.bot.instructions, instructions);
});

test("builderPrompt names the block, every built-in icon, and the workspaces only when there's a choice", () => {
  const one = builderPrompt({ workspaces: ["main"] });
  assert.match(one, /<<BOT>>/);
  for (const icon of BUILT_IN_BOT_ICONS) assert.ok(one.includes(icon), icon);
  assert.doesNotMatch(one, /workspace: one of/);
  assert.match(builderPrompt({ workspaces: ["main", "KREDIT-1"] }), /workspace: one of main, KREDIT-1/);
  // Every built-in icon passes the check a proposal goes through.
  for (const icon of BUILT_IN_BOT_ICONS) checkBot({ ...good, icon });
});

test("sharePrompt: copy the bot's files into the team folder by PR, never its memory, never merge", () => {
  const text = sharePrompt(checkBot(good), { fromDir: "C:\\ws\\.claude\\ledger\\bots\\jira-watch", teamDir: ".claude/dashboard/bots" });
  assert.match(text, /C:\/ws\/\.claude\/ledger\/bots\/jira-watch\//);
  assert.match(text, /\.claude\/dashboard\/bots\/jira-watch\//);
  assert.match(text, /Never copy memory\.md/);
  assert.match(text, /Don't merge it/);
});
