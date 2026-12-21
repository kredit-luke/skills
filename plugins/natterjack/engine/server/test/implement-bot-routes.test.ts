// An Implement launch's bot on the real server (main.ts): only a tag, remembered only when the
// launch made a choice, refused when the bot isn't here, and never written over a broken settings file.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freePort } from "./ports.ts";

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dash-implement-bot-routes-")));
const ROOT = path.join(TMP, "ws");
const SETTINGS = path.join(ROOT, ".claude", "ledger", "settings.json");
const PORT = await freePort();
const url = `http://localhost:${PORT}`;
let server: ChildProcess | null = null;
let token = "";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const w = (rel: string, data: unknown) => { const f = path.join(ROOT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof data === "string" ? data : JSON.stringify(data)); };
async function get(p: string) { const r = await fetch(url + p); return { status: r.status, body: await r.json() }; }
async function post(p: string, body: unknown) {
  const r = await fetch(url + p, { method: "POST", headers: { "Content-Type": "application/json", "X-Dash-Token": token }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
// Launch, then wait until the stand-in has finished, so the next launch isn't held by the run limit.
async function launch(body: unknown) {
  const r = await post("/api/runs", body);
  for (let i = 0; r.status === 201 && i < 80; i++) {
    const run = (await get("/api/runs")).body.runs.find((x: any) => x.id === r.body.run.id);
    if (run && run.status !== "running" && run.status !== "queued") break;
    await sleep(250);
  }
  return r;
}
const saved = () => JSON.parse(fs.readFileSync(SETTINGS, "utf-8")).issues?.implementBot;

// A stand-in claude, installed and signed in: a run started here finishes at once, and nothing real is launched.
const FAKE = `
const a = process.argv.slice(2);
if (a[0] === "--version") { console.log("2.1.0 (Claude Code)"); process.exit(0); }
if (a[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" })); process.exit(0); }
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0, num_turns: 1 }));
`;
function fakeClaude(): string {
  const bin = path.join(TMP, "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "fake-claude.mjs"), FAKE);
  const file = path.join(bin, process.platform === "win32" ? "claude.cmd" : "claude");
  if (process.platform === "win32") fs.writeFileSync(file, `@"${process.execPath}" "%~dp0fake-claude.mjs" %*\r\n`);
  else fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/fake-claude.mjs" "$@"\n`, { mode: 0o755 });
  return file;
}

before(async () => {
  w(".claude/dashboard/workspace.json", { name: "Shop", dashboard: { port: PORT }, codeHost: { kind: "none" } });
  w(".claude/dashboard/deck.json", { presets: [{ id: "implement", label: "Implement", prompt: "Implement the ticket." }] });
  w(".claude/dashboard/bots/engineer/bot.json", { name: "Engineer", color: "#112233", model: "haiku" });
  w(".claude/dashboard/bots/engineer/instructions.md", "Build things.\n");
  const main = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "main.ts");
  server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", main, "--port", String(PORT)], {
    env: { ...process.env, WORKSPACE_ROOT: ROOT, DASHBOARD_LEDGER_DIR: path.join(ROOT, ".claude", "ledger"), DASHBOARD_PORT: "", DASHBOARD_CLAUDE_BIN: fakeClaude() },
    stdio: "ignore",
  });
  for (let i = 0; i < 80 && !token; i++) {
    try { token = (await (await fetch(url + "/api/boot")).json()).token; } catch { await sleep(250); }
  }
  assert.ok(token, "the server came up");
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) await new Promise((r) => { server!.once("exit", r); server!.kill(); });
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

// The tests share one server and its settings file, so they run in order.

test("a launch on the dialog's own default (no bot, no intake bot) saves nothing", async () => {
  const r = await launch({ presetId: "implement", botId: "" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(!fs.existsSync(SETTINGS) || saved() === undefined, "an untouched default isn't a choice");
});

test("an Implement launch with a bot is tagged only, and the bot is remembered", async () => {
  const r = await launch({ presetId: "implement", botId: "engineer", model: "sonnet" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.run.botId, "engineer");
  assert.equal(r.body.run.botTagOnly, true);
  assert.equal(r.body.run.model, "sonnet", "the bot's model doesn't apply to a tag");
  assert.equal(saved(), "engineer");
  assert.equal((await get("/api/deck")).body.issues.implementBot, "engineer");
});

test("a launch without a botId (no bot field shown) chose nothing: nothing is saved", async () => {
  const r = await launch({ presetId: "implement" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(!r.body.run.botId);
  assert.equal(saved(), "engineer", "the earlier choice stays");
});

test("a bot this dashboard doesn't have is refused, and nothing is saved", async () => {
  const r = await launch({ presetId: "implement", botId: "gone" });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Unknown bot gone/);
  assert.equal(saved(), "engineer");
});

test("choosing no bot (\"\") is remembered, and the dialog then starts on none", async () => {
  const r = await launch({ presetId: "implement", botId: "" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.ok(!r.body.run.botId);
  assert.equal(saved(), "");
  assert.equal((await get("/api/deck")).body.issues.implementBot, null);
});

test("a settings file that doesn't parse is left alone: the run still starts", async () => {
  fs.writeFileSync(SETTINGS, '{"limits":{"maxConcurrentRuns":3},}');
  const r = await launch({ presetId: "implement", botId: "engineer" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.run.botId, "engineer");
  assert.equal(fs.readFileSync(SETTINGS, "utf-8"), '{"limits":{"maxConcurrentRuns":3},}');
  const s = await post("/api/settings", { limits: { maxConcurrentRuns: 4 } });
  assert.equal(s.status, 400);
  assert.match(s.body.error, /isn't valid JSON/);
});
