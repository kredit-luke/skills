/**
 * Which local copy of a pull request's file the Reviews page opens in Explore or VS Code.
 *
 * Every workspace (the main checkout and each worktree, however it was found: the ports
 * file, a folder-sourced clone under worktrees/, a native git worktree) has its own copy
 * of each repo at <workspace>/<relativePath> from repos.json (the workspace's own, else
 * the main one's), plus the workspace folder itself when it is a git checkout (a workspace
 * that is itself a repo, with or without repos.json). A copy belongs to the PR's repo when
 * its remote in repos.json names it, else when any of its git remotes does (a clone of a
 * personal fork has the PR's repo as "upstream", not origin).
 *
 * The pick, among copies on the PR's head branch: one at the PR's commit (a worktree
 * before the main checkout), else a worktree's, else the main checkout's; with none, the
 * main checkout as it is (its own branch's copy, not the PR's). A PR from a fork
 * (cross) can share its branch's name with a local one (a fork's main), so there only
 * a copy at the PR's commit counts, whatever its branch is called. Hosted dashboards only
 * look at the main checkout. Nothing is fetched or checked out: this only reads.
 *
 * The main checkout's copy (not the PR's) is the diff's old side, so a renamed file is
 * looked up there at its old path; a copy on the PR's branch has it at its new path.
 *
 * The file's paths come from the browser, so they get Explore's rules (resolveSafe): no
 * absolute or drive paths, no "..", nothing in .git, no symlink out of the copy. The
 * branch name is only compared with git's output, never passed to git.
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type { ReviewLocate } from "../../shared/api.ts";
import { resolveSafe } from "./explore.ts";
import { remoteKey } from "./handoff.ts";
import { readRepos } from "./repos.ts";
import { isGitCheckout, type Ws } from "./workspaces.ts";

const STATE_TTL_MS = 10_000;
const REMOTE_TTL_MS = 60_000;
const GIT_TIMEOUT_MS = 5000;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

function fail(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

/** A remote URL (https, scp-style, ssh, with or without .git) is the repo "owner/name". */
export function matchesRepo(remote: string | null | undefined, repo: string): boolean {
  const key = remoteKey(remote || null);
  const want = String(repo || "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  return !!key && !!want && (key === want || key.endsWith("/" + want));
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, encoding: "utf-8", timeout: GIT_TIMEOUT_MS, windowsHide: true }, (err, out) => resolve(err ? null : String(out).trim()));
  });
}

interface CopyState { branch: string | null; head: string | null }
const stateCache = new Map<string, { at: number; value: Promise<CopyState> }>();
const remoteCache = new Map<string, { at: number; value: Promise<string[]> }>();

/** Tests: forget what git said. */
export function clearLocateCache(): void {
  stateCache.clear(); remoteCache.clear();
}

function cached<T>(cache: Map<string, { at: number; value: Promise<T> }>, key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** A copy's branch and HEAD, in one git call (no branch when detached). */
function copyState(dir: string): Promise<CopyState> {
  return cached(stateCache, dir, STATE_TTL_MS, async () => {
    const out = await git(dir, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]);
    const [head, branch] = (out || "").split(/\r?\n/);
    return { head: head && SHA_RE.test(head) ? head.toLowerCase() : null, branch: branch && branch !== "HEAD" ? branch : null };
  });
}

/** Every remote's URL (origin, upstream...), from one `git remote -v`: a clone of a personal fork has the PR's repo as another remote. */
const remoteUrls = (dir: string) => cached(remoteCache, dir, REMOTE_TTL_MS, async () => {
  const out = await git(dir, ["remote", "-v"]);
  const urls = (out || "").split(/\r?\n/).map((l) => l.split(/\s+/)[1]).filter((u): u is string => !!u);
  return [...new Set(urls)];
});

/** A copy belongs to the repo when repos.json's remote names it, else when any of its git remotes does. */
async function belongs(dir: string, declared: string | null | undefined, repo: string): Promise<boolean> {
  if (matchesRepo(declared, repo)) return true;
  return (await remoteUrls(dir)).some((u) => matchesRepo(u, repo));
}

/**
 * The path the browser sent, with forward slashes, or an error: 400 when empty, 403 for
 * absolute or drive paths, ".." and .git (resolveSafe re-checks against the copy, links included).
 */
function checkPath(p: unknown): string {
  const r = String(p ?? "").replace(/\\/g, "/").trim();
  if (!r) throw fail(400, "path is required.");
  if (r.includes("\0") || r.startsWith("/") || /^[a-z]:/i.test(r)) throw fail(403, "Paths are relative to the repo.");
  const parts = r.split("/");
  if (parts.includes("..")) throw fail(403, "That path is outside the repo.");
  if (parts.some((s) => s.toLowerCase() === ".git")) throw fail(403, ".git is not browsable.");
  return r;
}

interface Candidate { ws: Ws; dir: string; main: boolean }

/** Each workspace's copy of the repo, main first. */
async function candidates(root: string, workspaces: Ws[], repo: string): Promise<Candidate[]> {
  const mainDefs = readRepos(root).repos;
  const found = await Promise.all(workspaces.map(async (ws) => {
    const own = readRepos(ws.path).repos;
    const defs = own.length ? own : mainDefs;
    const out: Candidate[] = [];
    const main = ws.source === "main";
    const self = path.resolve(ws.path);
    for (const def of defs) {
      const dir = path.join(ws.path, def.relativePath);
      if (path.resolve(dir) === self || !isGitCheckout(dir)) continue; // "." is the folder itself, below
      if (await belongs(dir, def.remote, repo)) out.push({ ws, dir, main });
    }
    // The workspace folder itself as a repo (repos.json's "." included, by its remotes).
    if (isGitCheckout(ws.path)) {
      const dot = defs.find((d) => path.resolve(ws.path, d.relativePath) === self);
      if (await belongs(ws.path, dot && dot.remote, repo)) out.push({ ws, dir: ws.path, main });
    }
    return out;
  }));
  return found.flat();
}

const realOr = (p: string) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

/** The file in a copy: on disk or not, its absolute path, and its path for Explore (relative to the main root). */
function fileIn(root: string, dir: string, rel: string, hosted: boolean): ReviewLocate["file"] {
  let full: string;
  try { full = resolveSafe(dir, rel); } catch (e) {
    if ((e as any).status === 404) return { exists: false, abs: null, explorePath: null };
    throw e;
  }
  let isFile = false;
  try { isFile = fs.statSync(full).isFile(); } catch {}
  if (!isFile) return { exists: false, abs: null, explorePath: null };
  const fromRoot = path.relative(realOr(root), realOr(full));
  const inside = !!fromRoot && !fromRoot.startsWith("..") && !path.isAbsolute(fromRoot);
  return { exists: true, abs: hosted ? null : full, explorePath: inside ? fromRoot.split(path.sep).join("/") : null };
}

export interface LocateOptions {
  /** The main workspace root (Explore's root). */
  root: string;
  /** Every workspace, as listWorkspaces gives them (main has source "main"). */
  workspaces: Ws[];
  /** "owner/name", already checked by the caller. */
  repo: string;
  /** The PR's head branch. */
  branch: string;
  /** The PR's head commit. */
  sha: string;
  /** The PR comes from a fork: its branch's name says nothing about a local copy, only its commit does. */
  cross?: boolean;
  /** The file, relative to the repo. */
  path: string;
  /**
   * A renamed file's old path. The main checkout's copy is the diff's old side, so there the
   * file is looked up here; a copy on the PR's branch has it at `path`.
   */
  oldPath?: string | null;
  hosted: boolean;
}

export async function locate(o: LocateOptions): Promise<ReviewLocate> {
  const sha = String(o.sha ?? "").trim().toLowerCase();
  if (!SHA_RE.test(sha)) throw fail(400, "Invalid sha.");
  const branch = String(o.branch ?? "").trim();
  if (!branch || branch.length > 255) throw fail(400, "Invalid branch.");
  const rel = checkPath(o.path);
  const oldRel = o.oldPath ? checkPath(o.oldPath) : null;

  let cands = await candidates(o.root, o.workspaces, o.repo);
  if (o.hosted) cands = cands.filter((c) => c.main);
  const states = await Promise.all(cands.map((c) => copyState(c.dir)));
  const all = cands.map((c, i) => ({ ...c, ...states[i] }));
  const atSha = (c: { head: string | null }) => !!c.head && c.head.startsWith(sha);
  const onBranch = o.cross ? all.filter(atSha) : all.filter((c) => c.branch === branch);
  const exact = onBranch.filter(atSha);
  const pick = exact.find((c) => !c.main) || exact[0] || onBranch.find((c) => !c.main) || onBranch[0] || null;
  const main = all.find((c) => c.main) || null;
  const copy = pick || main;
  if (!copy) {
    return { kind: "none", workspace: null, branch: null, atHead: false, headSha: null, file: { exists: false, abs: null, explorePath: null } };
  }
  return {
    kind: pick ? "branch" : "main",
    workspace: copy.ws.name,
    branch: copy.branch,
    atHead: atSha(copy),
    headSha: copy.head ? copy.head.slice(0, 7) : null,
    file: fileIn(o.root, copy.dir, pick ? rel : oldRel ?? rel, o.hosted),
  };
}
