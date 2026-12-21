// Which local copy of a PR's file the Reviews page opens: a worktree on the PR's branch
// (a folder-sourced clone under worktrees/, or a native git worktree), else the main
// checkout; the file's path is checked like Explore's.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { listWorkspaces, worktreeRefreshes } from "../src/workspaces.ts";
import { clearLocateCache, locate, matchesRepo } from "../src/review-locate.ts";

// Not .native: see workspaces.test.ts (8.3 short names on Windows CI).
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dash-locate-")));
after(async () => { await worktreeRefreshes(); fs.rmSync(TMP, { recursive: true, force: true }); });
beforeEach(() => clearLocateCache());

const TICKET = /[A-Z][A-Z0-9]*-\d+/;
const APPS = { api: { dir: "api", port: 8080 } };
const HTTPS = "https://github.com/acme/api.git";
const SCP = "git@github.com:acme/api.git";
const BRANCH = "feature/ENG-12";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

let n = 0;
/**
 * An upstream repo with main (README, src/app.ts) and the PR branch, which adds
 * src/new.ts in its first commit (`first`) and changes it in its second (`head`).
 */
function upstream() {
  const dir = path.join(TMP, `up-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  write(path.join(dir, "README.md"), "x\n");
  write(path.join(dir, "src", "app.ts"), "export const a = 1;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "checkout", "-q", "-b", BRANCH);
  write(path.join(dir, "src", "new.ts"), "export const b = 1;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "add new");
  const first = git(dir, "rev-parse", "HEAD");
  write(path.join(dir, "src", "new.ts"), "export const b = 2;\n");
  git(dir, "commit", "-q", "-am", "change new");
  const head = git(dir, "rev-parse", "HEAD");
  git(dir, "checkout", "-q", "main");
  return { dir, first, head };
}

/** A clone of upstream at dest, with origin pointing at `remote` (a code host URL, as in real life). */
function clone(up: string, dest: string, remote: string, branch?: string) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  execFileSync("git", ["clone", "-q", up, dest], { stdio: "ignore" });
  if (branch) git(dest, "checkout", "-q", "-b", branch, `origin/${branch}`);
  git(dest, "remote", "set-url", "origin", remote);
  return dest;
}

interface Fixture { root: string; up: ReturnType<typeof upstream> }
/** A workspace root with repos.json naming api, and api cloned on main. */
let shared: ReturnType<typeof upstream> | null = null;
function workspace(repos: Record<string, unknown>[] = [{ name: "api", relativePath: "api", remote: HTTPS }]): Fixture {
  const up = (shared ??= upstream()); // only ever cloned, never changed
  const root = path.join(TMP, `ws-${++n}`);
  write(path.join(root, "repos.json"), JSON.stringify({ repos }));
  clone(up.dir, path.join(root, "api"), HTTPS);
  return { root, up };
}
/** A folder-sourced clone (worktrees/<name>/ with a .worktree.json, its repos a separate `git clone`). */
function folderClone(f: Fixture, name: string, remote = SCP, branch: string | null = BRANCH) {
  const ws = path.join(f.root, "worktrees", name);
  write(path.join(ws, ".worktree.json"), JSON.stringify({ ticketId: name }));
  return clone(f.up.dir, path.join(ws, "api"), remote, branch || undefined);
}

const all = (root: string) => listWorkspaces({ root, wtRoot: path.join(root, "worktrees"), portsData: {}, apps: APPS, ticketInText: TICKET });
const find = (f: Fixture, over: Partial<Parameters<typeof locate>[0]> = {}) =>
  locate({ root: f.root, workspaces: all(f.root), repo: "acme/api", branch: BRANCH, sha: f.up.head, path: "src/new.ts", hosted: false, ...over });
const rel = (root: string, p: string) => path.relative(root, p).split(path.sep).join("/");

test("matchesRepo: https, scp, ssh and .git forms, any case; other repos don't", () => {
  for (const r of [HTTPS, SCP, "https://github.com/acme/api", "ssh://git@github.com/acme/api.git", "https://GitHub.com/Acme/API/"]) {
    assert.ok(matchesRepo(r, "acme/api"), r);
  }
  assert.ok(matchesRepo(HTTPS, "ACME/Api"));
  for (const r of ["https://github.com/acme/api-web.git", "https://github.com/acme/xapi", "git@github.com:other/api.git", null, ""]) {
    assert.ok(!matchesRepo(r, "acme/api"), String(r));
  }
});

test("a folder-sourced clone on the PR's branch at its head commit", async () => {
  const f = workspace();
  const dir = folderClone(f, "ENG-12");
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "ENG-12");
  assert.equal(r.branch, BRANCH);
  assert.equal(r.atHead, true);
  assert.equal(r.headSha, f.up.head.slice(0, 7));
  assert.equal(r.file.exists, true);
  assert.equal(path.resolve(r.file.abs!).toLowerCase(), path.join(dir, "src", "new.ts").toLowerCase());
  assert.equal(r.file.explorePath, "worktrees/ENG-12/api/src/new.ts");
});

test("a folder-sourced clone on the branch but behind the PR's head", async () => {
  const f = workspace();
  const dir = folderClone(f, "ENG-12");
  git(dir, "reset", "-q", "--hard", f.up.first);
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.atHead, false);
  assert.equal(r.headSha, f.up.first.slice(0, 7));
});

test("several copies on the branch: the one at the PR's head wins", async () => {
  const f = workspace();
  const behind = folderClone(f, "ENG-12-a");
  git(behind, "reset", "-q", "--hard", f.up.first);
  folderClone(f, "ENG-12-b");
  const r = await find(f);
  assert.equal(r.workspace, "ENG-12-b");
  assert.equal(r.atHead, true);
});

test("a native git worktree on the branch is found; outside the workspace it has no Explore path", async () => {
  const f = workspace();
  const wt = path.join(TMP, `elsewhere-${n}`, "ENG-12", "api");
  git(path.join(f.root, "api"), "worktree", "add", "-q", "-b", BRANCH, wt, `origin/${BRANCH}`);
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "ENG-12");
  assert.equal(r.atHead, true);
  assert.equal(r.file.exists, true);
  assert.ok(r.file.abs);
  assert.equal(r.file.explorePath, null);
});

test("nobody has the branch: the main checkout, on the branch it's on", async () => {
  const f = workspace([{ name: "api", relativePath: "api", remote: HTTPS, defaultBranch: "develop" }]);
  folderClone(f, "ENG-99", SCP, null); // a worktree of the repo, but on main
  const r = await find(f, { path: "src/app.ts" });
  assert.equal(r.kind, "main");
  assert.equal(r.workspace, "Main Workspace");
  assert.equal(r.branch, "main"); // what's checked out, not repos.json's defaultBranch
  assert.equal(r.file.exists, true);
  assert.equal(r.file.explorePath, "api/src/app.ts");
});

test("a file the PR adds isn't on the main checkout's disk", async () => {
  const f = workspace([{ name: "api", relativePath: "api" }]); // no remote: read from git
  const r = await find(f);
  assert.equal(r.kind, "main");
  assert.deepEqual(r.file, { exists: false, abs: null, explorePath: null });
});

test("a detached main checkout has no branch", async () => {
  const f = workspace();
  git(path.join(f.root, "api"), "checkout", "-q", "--detach");
  const r = await find(f, { path: "src/app.ts" });
  assert.equal(r.kind, "main");
  assert.equal(r.branch, null);
});

test("the main checkout on the branch at the PR's head beats a worktree behind it", async () => {
  const f = workspace();
  git(path.join(f.root, "api"), "checkout", "-q", "-b", BRANCH, `origin/${BRANCH}`);
  const behind = folderClone(f, "ENG-12");
  git(behind, "reset", "-q", "--hard", f.up.first);
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "Main Workspace");
  assert.equal(r.atHead, true);
});

test("on the branch but at no copy's head: a worktree before the main checkout", async () => {
  const f = workspace();
  const api = path.join(f.root, "api");
  git(api, "checkout", "-q", "-b", BRANCH, `origin/${BRANCH}`);
  git(api, "reset", "-q", "--hard", f.up.first);
  const wt = folderClone(f, "ENG-12");
  git(wt, "reset", "-q", "--hard", f.up.first);
  const r = await find(f);
  assert.equal(r.workspace, "ENG-12");
  assert.equal(r.atHead, false);
});

test("a fork's PR from its main: the local main isn't the PR's branch unless it's at the PR's head", async () => {
  const f = workspace();
  // The fork's branch is named main, like the local checkout, but holds the PR's commits.
  const r = await find(f, { branch: "main", cross: true, path: "src/app.ts" });
  assert.equal(r.kind, "main");
  assert.equal(r.workspace, "Main Workspace");
  assert.equal(r.atHead, false);
  // Same request without cross: the name alone matches (a same-repo PR from main).
  clearLocateCache();
  assert.equal((await find(f, { branch: "main", path: "src/app.ts" })).kind, "branch");
});

test("a fork's PR: a copy at the PR's head counts, whatever its local branch is called", async () => {
  const f = workspace();
  folderClone(f, "ENG-12"); // checked out as feature/ENG-12, at the PR's head
  const r = await find(f, { branch: "main", cross: true });
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "ENG-12");
  assert.equal(r.atHead, true);
});

test("a workspace that is itself a repo and has repos.json: the root repo is found, and its worktree on the branch", async () => {
  const tools = upstream();
  const root = path.join(TMP, `ws-${++n}`);
  clone(tools.dir, root, "https://github.com/acme/tools.git");
  write(path.join(root, "repos.json"), JSON.stringify({ repos: [{ name: "api", relativePath: "api", remote: HTTPS }] }));
  clone((shared ??= upstream()).dir, path.join(root, "api"), HTTPS);
  const f: Fixture = { root, up: tools };

  const onMain = await find(f, { repo: "acme/tools", path: "src/app.ts" });
  assert.equal(onMain.kind, "main");
  assert.equal(onMain.workspace, "Main Workspace");
  assert.equal(onMain.file.explorePath, "src/app.ts");
  assert.equal((await find(f, { path: "src/app.ts" })).file.explorePath, "api/src/app.ts"); // the child repo still resolves

  const wt = path.join(TMP, `elsewhere-${n}`, "tools-ENG-12");
  git(root, "worktree", "add", "-q", "-b", BRANCH, wt, `origin/${BRANCH}`);
  all(root); await worktreeRefreshes(); // the root's worktree list was cached before this one existed
  clearLocateCache();
  const r = await find(f, { repo: "acme/tools" });
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "tools-ENG-12");
  assert.equal(r.atHead, true);
  assert.equal(r.file.exists, true);
});

test("the main checkout on the PR's branch counts as the branch copy", async () => {
  const f = workspace();
  git(path.join(f.root, "api"), "checkout", "-q", "-b", BRANCH, `origin/${BRANCH}`);
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "Main Workspace");
  assert.equal(r.atHead, true);
});

test("remotes from git when repos.json has none: https main, scp worktree", async () => {
  const f = workspace([{ name: "api", relativePath: "api" }]);
  folderClone(f, "ENG-12", SCP);
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "ENG-12");
});

test("a clone whose origin is a personal fork is found by its other remote (upstream = the PR's repo)", async () => {
  const f = workspace([{ name: "api", relativePath: "api" }]); // no remote in repos.json: read from git
  const dir = folderClone(f, "ENG-12", "https://github.com/other/api.git");
  git(dir, "remote", "add", "upstream", SCP);
  const r = await find(f);
  assert.equal(r.kind, "branch");
  assert.equal(r.workspace, "ENG-12");
  // A clone with no remote naming the repo still isn't one.
  const g = workspace([{ name: "api", relativePath: "api" }]);
  folderClone(g, "ENG-13", "https://github.com/other/api.git");
  assert.equal((await find(g)).workspace, "Main Workspace");
});

test("a renamed file: the main copy (the diff's old side) is looked up at oldPath, a branch copy at path", async () => {
  const f = workspace();
  const onMain = await find(f, { path: "src/renamed.ts", oldPath: "src/app.ts" });
  assert.equal(onMain.kind, "main");
  assert.equal(onMain.file.exists, true);
  assert.equal(onMain.file.explorePath, "api/src/app.ts");
  assert.equal((await find(f, { path: "src/renamed.ts" })).file.exists, false, "without oldPath the new path is looked up");

  folderClone(f, "ENG-12");
  clearLocateCache();
  const onBranch = await find(f, { path: "src/new.ts", oldPath: "src/app.ts" });
  assert.equal(onBranch.kind, "branch");
  assert.equal(onBranch.file.explorePath, "worktrees/ENG-12/api/src/new.ts");

  for (const p of ["../repos.json", "/etc/passwd", ".git/config"]) {
    await assert.rejects(find(f, { oldPath: p }), (e: any) => e.status === 403, JSON.stringify(p));
  }
});

test("hosted: only the main checkout, and no absolute path", async () => {
  const f = workspace();
  folderClone(f, "ENG-12");
  const r = await find(f, { hosted: true, path: "src/app.ts" });
  assert.equal(r.kind, "main");
  assert.equal(r.workspace, "Main Workspace");
  assert.equal(r.file.exists, true);
  assert.equal(r.file.abs, null);
  assert.equal(r.file.explorePath, "api/src/app.ts");
});

test("a repo no copy belongs to", async () => {
  const f = workspace();
  const r = await find(f, { repo: "acme/web" });
  assert.equal(r.kind, "none");
  assert.equal(r.workspace, null);
  assert.deepEqual(r.file, { exists: false, abs: null, explorePath: null });
});

test("unsafe paths and bad input are refused", async () => {
  const f = workspace();
  for (const p of ["../repos.json", "src/../../repos.json", "/etc/passwd", "C:/Windows/win.ini", "c:secret", ".git/config", "src/.git/x", "a\0b", ""]) {
    await assert.rejects(find(f, { path: p }), (e: any) => e.status === 403 || e.status === 400, JSON.stringify(p));
  }
  await assert.rejects(find(f, { sha: "not-a-sha" }), (e: any) => e.status === 400);
  await assert.rejects(find(f, { sha: "abc" }), (e: any) => e.status === 400);
  await assert.rejects(find(f, { branch: "" }), (e: any) => e.status === 400);

  const outside = path.join(TMP, `outside-${n}`);
  write(path.join(outside, "secret.txt"), "s");
  try { fs.symlinkSync(outside, path.join(f.root, "api", "escape"), "junction"); } catch { return; } // no permission to link
  await assert.rejects(find(f, { path: "escape/secret.txt" }), (e: any) => e.status === 403);
});

test("the file's paths are inside the copy the branch lives in", async () => {
  const f = workspace();
  const dir = folderClone(f, "ENG-12");
  const r = await find(f, { path: "src\\app.ts" });
  assert.equal(r.file.exists, true);
  assert.equal(rel(f.root, r.file.abs!), rel(f.root, path.join(dir, "src", "app.ts")));
});
