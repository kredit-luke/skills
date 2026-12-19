// The run page's markdown viewer reads only .md files from ~/.claude/plans, this workspace's
// folders and the run's outputs; ~ and paths relative to the run's folders resolve first, and a
// relative or bare name is also looked for in the outputs folder, ~/.claude/plans and the files the run touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRunMarkdown } from "../src/md-file.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "md-file-"));
const real = (p: string) => fs.realpathSync.native(p);
const write = (p: string, text: string, mtime?: number) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  if (mtime) fs.utimesSync(p, mtime, mtime);
};
const status = (fn: () => unknown, code: number, label = "") => assert.throws(fn, (e: any) => e.status === code, label);

test("readRunMarkdown reads a markdown file in ~/.claude/plans or a workspace, nothing else", () => {
  const home = tmp(), ws = tmp(), elsewhere = tmp();
  const plans = path.join(home, ".claude", "plans");
  fs.mkdirSync(plans, { recursive: true });
  fs.writeFileSync(path.join(plans, "ENG-1-retries.md"), "# Plan");
  fs.mkdirSync(path.join(ws, "docs"));
  fs.writeFileSync(path.join(ws, "docs", "HANDOFF.md"), "handoff");
  fs.writeFileSync(path.join(ws, ".env"), "SECRET=1");
  fs.writeFileSync(path.join(elsewhere, "notes.md"), "not ours");
  fs.writeFileSync(path.join(home, "notes.md"), "home");
  const opts = { home, bases: [ws], roots: [ws] };

  assert.deepEqual(readRunMarkdown("~/.claude/plans/ENG-1-retries.md", opts), { path: real(path.join(plans, "ENG-1-retries.md")), text: "# Plan", others: [] });
  assert.equal(readRunMarkdown("docs/HANDOFF.md", opts).text, "handoff");
  assert.equal(readRunMarkdown("./docs/HANDOFF.md", opts).text, "handoff");
  assert.equal(readRunMarkdown(path.join(ws, "docs", "HANDOFF.md"), opts).text, "handoff");
  assert.equal(readRunMarkdown(" docs/HANDOFF.md ", opts).text, "handoff");

  const refused = (raw: string, code: number) => status(() => readRunMarkdown(raw, opts), code, raw);
  refused(".env", 400);
  refused("", 400);
  refused("~/notes.md", 403);
  refused(path.join(elsewhere, "notes.md"), 403);
  refused("../" + path.basename(elsewhere) + "/notes.md", 403);
  refused("~/.claude/plans/../../notes.md", 403);
  refused("docs/missing.md", 404);
  fs.mkdirSync(path.join(ws, "dir.md"));
  refused("dir.md", 404);

  // A symlink is followed to where it points: out of the roots, or to a file that isn't markdown, is refused.
  try { fs.symlinkSync(path.join(elsewhere, "notes.md"), path.join(ws, "sneaky.md")); } catch { return; }
  refused("sneaky.md", 403);
  fs.symlinkSync(path.join(ws, ".env"), path.join(ws, "env.md"));
  refused("env.md", 400);
});

test("readRunMarkdown opens the worktree's file before the start folder's, even an older one, and lists the other", () => {
  const home = tmp(), main = tmp(), wt = tmp();
  write(path.join(main, "HANDOFF.md"), "main's", Date.parse("2026-12-02") / 1000);
  write(path.join(wt, "HANDOFF.md"), "the worktree's", Date.parse("2026-12-01") / 1000);
  write(path.join(main, "ONLY-MAIN.md"), "only in main");
  const opts = { home, bases: [wt, main], roots: [main, wt] };
  assert.deepEqual(readRunMarkdown("HANDOFF.md", opts), { path: real(path.join(wt, "HANDOFF.md")), text: "the worktree's", others: [real(path.join(main, "HANDOFF.md"))] });
  assert.equal(readRunMarkdown("ONLY-MAIN.md", opts).text, "only in main");
});

test("readRunMarkdown reads no more than maxBytes", () => {
  const home = tmp(), ws = tmp();
  fs.writeFileSync(path.join(ws, "BIG.md"), "x".repeat(50));
  fs.writeFileSync(path.join(ws, "SMALL.md"), "small");
  const opts = { home, bases: [ws], roots: [ws], maxBytes: 10 };
  assert.match(readRunMarkdown("BIG.md", opts).text, /^x{10}\n\n…\(cut here\)$/);
  assert.equal(readRunMarkdown("SMALL.md", opts).text, "small");
});

/** A run: its start folder, an outputs folder, a second workspace it didn't start in, and ~/.claude/plans. */
function setup() {
  const home = tmp(), ws = tmp(), other = tmp(), outputs = tmp(), elsewhere = tmp();
  const plans = path.join(home, ".claude", "plans");
  fs.mkdirSync(plans, { recursive: true });
  const searchDirs = [{ path: outputs, label: "this run's outputs folder", deep: true }, { path: plans, label: "~/.claude/plans" }];
  return { home, ws, other, outputs, elsewhere, plans, opts: { home, bases: [ws], roots: [ws, other, outputs], searchDirs, known: [] as string[] } };
}

test("a bare name in the run's outputs folder opens, in a subfolder too", () => {
  const { outputs, opts } = setup();
  write(path.join(outputs, "stories", "phase1-stories.md"), "# Stories");
  write(path.join(outputs, "ENG-12-investigation-queries.md"), "# Queries");
  assert.deepEqual(readRunMarkdown("phase1-stories.md", opts), { path: real(path.join(outputs, "stories", "phase1-stories.md")), text: "# Stories", others: [] });
  assert.equal(readRunMarkdown("ENG-12-investigation-queries.md", opts).text, "# Queries");
  assert.equal(readRunMarkdown("stories/phase1-stories.md", opts).text, "# Stories");
});

test("a bare name in ~/.claude/plans opens", () => {
  const { plans, opts } = setup();
  write(path.join(plans, "ENG-14-md-links.md"), "# Plan");
  assert.equal(readRunMarkdown("ENG-14-md-links.md", opts).text, "# Plan");
});

test("a name or relative path that ends a file the run touched opens it", () => {
  const { other, opts } = setup();
  const notes = path.join(other, "docs", "notes.md");
  write(notes, "touched");
  const known = [path.join(other, "src", "a.ts"), notes];
  assert.equal(readRunMarkdown("notes.md", { ...opts, known }).text, "touched");
  assert.equal(readRunMarkdown("docs/notes.md", { ...opts, known }).text, "touched");
  if (process.platform === "win32") assert.equal(readRunMarkdown("DOCS/Notes.md", { ...opts, known }).text, "touched");
  status(() => readRunMarkdown("other/notes.md", { ...opts, known }), 404);
  status(() => readRunMarkdown("notes.md", opts), 404);
});

test("two files with the name: the newest opens, the rest are listed, and one file found two ways is listed once", () => {
  const { other, outputs, opts } = setup();
  const older = path.join(other, "plan.md"), newer = path.join(outputs, "deep", "plan.md"), middle = path.join(other, "b", "plan.md");
  write(older, "older", Date.parse("2026-12-01") / 1000);
  write(middle, "in between", Date.parse("2026-12-02") / 1000);
  write(newer, "newer", Date.parse("2026-12-03") / 1000);
  const known = [middle, older, process.platform === "win32" ? middle.toUpperCase() : middle];
  assert.deepEqual(readRunMarkdown("plan.md", { ...opts, known }), { path: real(newer), text: "newer", others: [real(middle), real(older)] });
});

test("a name the run's own folder has opens that file, even when a same-named one elsewhere is newer", () => {
  const { ws, outputs, opts } = setup();
  write(path.join(ws, "README.md"), "the run's", Date.parse("2026-12-01") / 1000);
  write(path.join(outputs, "README.md"), "outputs'", Date.parse("2026-12-03") / 1000);
  assert.deepEqual(readRunMarkdown("README.md", opts), { path: real(path.join(ws, "README.md")), text: "the run's", others: [real(path.join(outputs, "README.md"))] });
});

test("the run's own folder picks the file that opens; the others stay newest first", () => {
  const { ws, other, outputs, opts } = setup();
  write(path.join(ws, "PLAN.md"), "worktree's", Date.parse("2026-12-01") / 1000);
  write(path.join(other, "PLAN.md"), "start folder's", Date.parse("2026-12-02") / 1000);
  write(path.join(outputs, "PLAN.md"), "outputs'", Date.parse("2026-12-03") / 1000);
  assert.deepEqual(readRunMarkdown("PLAN.md", { ...opts, bases: [ws, other] }), {
    path: real(path.join(ws, "PLAN.md")), text: "worktree's", others: [real(path.join(outputs, "PLAN.md")), real(path.join(other, "PLAN.md"))],
  });
});

test("touched files outside the roots, UNC and drive-relative paths, and non-markdown files are refused; UNC paths are never touched", (t) => {
  const { ws, elsewhere, outputs, opts } = setup();
  write(path.join(elsewhere, "secret.md"), "not ours");
  write(path.join(outputs, "real.md"), "ours");
  fs.mkdirSync(path.join(ws, "folder.md"));
  const unc = "\\\\attacker\\share\\secret.md";
  const known = [path.join(elsewhere, "secret.md"), unc, "//attacker/share/real.md", "\\\\?\\UNC\\attacker\\share\\real.md", "C:real.md", path.join(ws, "folder.md")];
  // Every fs call md-file.ts makes on a path is recorded (realpathSync itself is left alone: mocking it would drop .native).
  const spies = [...["statSync", "lstatSync", "existsSync", "readdirSync", "openSync", "accessSync"].map((name) => t.mock.method(fs, name as any)), t.mock.method(fs.realpathSync, "native")];
  const calls = () => spies.flatMap((s: any) => s.mock.calls.map((c: any) => String(c.arguments[0])));

  status(() => readRunMarkdown("secret.md", { ...opts, known }), 404);
  assert.deepEqual(readRunMarkdown("real.md", { ...opts, known }), { path: real(path.join(outputs, "real.md")), text: "ours", others: [] });
  status(() => readRunMarkdown("folder.md", { ...opts, known }), 404);
  status(() => readRunMarkdown(unc, opts), 403);
  status(() => readRunMarkdown("//attacker/share/real.md", opts), 403);
  assert.ok(calls().length > 0, "the spies saw the fs calls");
  assert.deepEqual(calls().filter((c) => /^[\\/]{2}|attacker|^[a-z]:(?![\\/])/i.test(c)), []);
});

test("a name with .. or a drive prefix matches nothing, even a file it would reach", () => {
  const { ws, opts } = setup();
  write(path.join(ws, "docs", "HANDOFF.md"), "handoff");
  const known = [path.join(ws, "docs", "HANDOFF.md")];
  status(() => readRunMarkdown("docs/../docs/HANDOFF.md", { ...opts, known }), 403);
  status(() => readRunMarkdown("../" + path.basename(ws) + "/docs/HANDOFF.md", { ...opts, known }), 403);
  status(() => readRunMarkdown("docs//HANDOFF.md", { ...opts, known }), 400);
  status(() => readRunMarkdown("C:docs/HANDOFF.md", { ...opts, known }), 400);
});

test("the outputs walk skips links and junctions", () => {
  const { outputs, other, opts } = setup();
  write(path.join(other, "inside", "linked.md"), "through a link");
  try { fs.symlinkSync(path.join(other, "inside"), path.join(outputs, "link"), "junction"); } catch { return; }
  status(() => readRunMarkdown("linked.md", opts), 404);
});

test("not found: the message names where it looked by label, never a folder", () => {
  const { home, ws, outputs, opts } = setup();
  const known = [path.join(ws, "a.md"), path.join(ws, "b.md")];
  assert.throws(() => readRunMarkdown("missing.md", { ...opts, known }), (e: any) => {
    assert.equal(e.status, 404);
    for (const label of ["the folder the run started in", "this run's outputs folder", "~/.claude/plans", "2 files this run touched"]) assert.ok(e.message.includes(label), `${e.message} names ${label}`);
    for (const folder of [home, ws, outputs]) assert.ok(!e.message.includes(folder), `${e.message} doesn't show ${folder}`);
    assert.doesNotMatch(e.message, /cleaned up/);
    return true;
  });
  assert.throws(() => readRunMarkdown("missing.md", { ...opts, bases: [ws, home] }), /the run's worktree and the folder it started in/);
});

test("not found after the outputs folder was cleaned up says so", () => {
  const { opts } = setup();
  const searchDirs = opts.searchDirs.slice(1);
  assert.throws(() => readRunMarkdown("phase1-stories.md", { ...opts, searchDirs, outputsCleaned: true }), (e: any) => e.status === 404 && /outputs folder has been cleaned up/.test(e.message) && !/this run's outputs folder,/.test(e.message));
});
