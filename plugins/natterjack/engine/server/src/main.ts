/**
 * Workspace dashboard server: a local console for a multi-repo workspace.
 *
 *   node --disable-warning=ExperimentalWarning <engine>/server/src/main.ts [--port N]
 *   Port: --port, else the DASHBOARD_PORT env var, else workspace.json dashboard.port, else 3333.
 *
 * Serves the JSON API under /api (contract: <engine>/shared/api.ts) and the
 * built Angular app from <engine>/dist/browser. Local by default: binds 127.0.0.1,
 * rejects non-loopback Host headers, and every POST needs the per-install token.
 * Hosted mode (DASHBOARD_HOSTED, see hosted.ts) serves one person from a container
 * behind the company's login proxy instead.
 *
 * Config: .claude/dashboard/*.json + brand/ (the team's; see config.ts).
 * State:  .claude/ledger/ (gitignored): runs, app jobs, token, tracker key, personal links.
 */

import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { restartSelf } from "./self-restart.ts";
import type { Boot, BotsResponse, DeleteRunsResponse, FactoryGateId, FactoryGateResult, FactoryIntake, FactoryNotice, ImportRunJob, LaunchRequest, ProfileInfo, PublishPlanResponse, Routine, RoutinesResponse, RunEvent, RunMeta, SessionFolder, SessionFoldersResponse, TerminalSession, TerminalSessionsResponse } from "../../shared/api.ts";
import { implementTicket, runTicket } from "../../shared/run-ticket.ts";
import { runWorkspace } from "../../shared/run-workspace.ts";
import { CLAUDE_SESSION_ENV } from "./claude.ts";
import {
  BRAND_DIR, DASHBOARD_DIR, ENGINE_FOLDER, LEDGER_DIR, WORKSPACE_ROOT,
  dashboardPort, portsFile, readConfigFile, ticketInTextRe, ticketRe, workspaceConfig, worktreeRoot,
} from "./config.ts";
import * as workspaces from "./workspaces.ts";
import type { Ws } from "./workspaces.ts";

// The dashboard outlives whatever launched it. If that was a Claude Code session,
// its per-session markers are in our env and would leak into every process we
// start (apps, terminals). claude.ts strips them per spawn too; drop them here once.
for (const key of CLAUDE_SESSION_ENV) delete process.env[key];

import { IMPLEMENT_PROMPT, REPLYABLE, RunManager, TERMINAL_QUIET_MS, httpError, runLabel, watchActive } from "./runs.ts";
import { claudeDir, findSession, forkSession, isInside, listSessions as listTerminalSessions, suggestFolders, type SessionInfo } from "./sessions.ts";
import { Deck } from "./deck.ts";
import { Routines, Scheduler, describeSchedule, type FireOutcome } from "./routines.ts";
import { Bots, ICON_MAX_BYTES, autoCreatesRoutine, botPrompt, botTag, builderPrompt, effectiveImplementBot, iconPrompt, launchBotPlan, sharePrompt, svgFromAnswer } from "./bots.ts";
import { JiraTriggers } from "./bot-triggers.ts";
import { TRANSCRIBE_MAX_BYTES, WHISPER_MODELS, Whisper, pickModel, whisperInstallCommand, whisperPrompt } from "./whisper.ts";
import { hardware } from "./hardware.ts";
import { Inbox, gh as ghJson } from "./inbox.ts";
import { Reviews, askChangePrompt, numberParam, repoParam, threadIdParam } from "./reviews.ts";
import { locate as locateReviewFile } from "./review-locate.ts";
import { Standup, dayParam, sinceParam } from "./standup.ts";
import { type FactoryRun, type FoundPr, type PrLookup, type PrLookupHistory, addDiscoveredPrs, gateApprovalReply, gateContinuation, prLookups, runPrLookups, webhookTarget, auditCsv, auditRows, buildBoard, factoryConfigState, factoryLaunchBlocker, factoryNotices, inFlightTickets, intakeCandidates, manifestFile, normalizeManifest, overrideGateDecision, rateAssessment, readManifests, readPlan, recordGateDecision, relatedPrs, saveFactoryConfig, setPrStates } from "./factory.ts";
import { Watcher, commandAllowed } from "./watches.ts";
import { Usage } from "./usage.ts";
import { UsageHistory } from "./usage-history.ts";
import { usageSummary } from "./usage-summary.ts";
import { AppLauncher, appsConfig } from "./apps.ts";
import { LiveHub } from "./live.ts";
import { Trackers } from "./issues/index.ts";
import { MEETING_ID_RE, Meetings, meetingsErrorStatus, meetingsTicketSkill, type MeetingSource } from "./meetings/index.ts";
import { launchWithFile, meetingAskLaunch } from "./meetings/prompt.ts";
import { MeetingTicketLinks, MeetingTickets, TICKETS_FILE, recordRunTickets } from "./meetings/tickets.ts";
import { readLinks, saveLink, deleteLink, readRepoReadme } from "./links.ts";
import { Machine, nativeArgSafe, openTerminal, resolvedSpecs, terminalArg } from "./machine.ts";
import { type RepoDef, cloneStep, cloneTargets, readRepos, reposStatus } from "./repos.ts";
import { readRunMarkdown } from "./md-file.ts";
import { buildSnapshot, carryOver, downloadStep, downloadTargets, dropManifestCache, fetchManifest, planSnapshot, publishSnapshot, snapshotStatus, writeManifest } from "./snapshot.ts";
import type { PublishPlan } from "./snapshot.ts";
import { installerRoles } from "./installer.ts";
import type { SnapshotFile } from "./snapshot-sources/index.ts";
import type { Manifest } from "./snapshot-sources/manifest.ts";
import { SnapshotSources } from "./snapshot-sources/index.ts";
import type { SnapshotSource } from "./snapshot-sources/index.ts";
import { ACCESS_LOCKED, accessInfo, lockedAccess, lockedRole, parseAccess, readProfile, reapplyProfile, refuseAccessChange, refuseRoleChange, setAccess, setRole } from "./profile.ts";
import { DocSites, docAreas, docSources } from "./docs.ts";
import { Knowledge } from "./knowledge/index.ts";
import { agentOf, agentStatuses, isAgentId, type AgentId, type AgentStatus } from "./agents/index.ts";
import { findSkill } from "./agents/skills.ts";
import { addAgentServer, addArgs, agentServerName, claudeServersToCopy, listAgentServers, needsTerminal, removeAgentServer, signInSupport, terminalCommand, type OtherAgent } from "./agents/mcp.ts";
import { checkConfig } from "./connections.ts";
import { KNOWLEDGE_TOOLS, addStoreSource, chosenTools, saveTools } from "./knowledge/tools.ts";
import { DocsProviders } from "./docs-providers/index.ts";
import { Memory } from "./memory.ts";
import { People } from "./people/index.ts";
import { Connections, listedName, samePath } from "./connections.ts";
import { McpLogin, PTY_SIGN_IN } from "./mcp-login.ts";
import { Search } from "./search.ts";
import { askClaude, claudeAuth, claudeAuthCached, claudeEnv } from "./claude.ts";
import { infrastructure } from "./infrastructure.ts";
import { RunChanges, touchedPaths } from "./run-changes.ts";
import type { RunWorktree } from "./run-changes.ts";
import { Attachments, CHANGE_MAP_RE, MAX_ATTACHMENT_BYTES, changeMapHeaders, contentTypeOf, outputHeaders } from "./attachments.ts";
import { HandoffTokens, MAX_BUNDLE_BYTES, buildBundle, importBundle, remoteKey } from "./handoff.ts";
import { LinkTokens, REMOTE_PREFIX, linkTokenOf } from "./link-tokens.ts";
import { HostedLink } from "./hosted-link.ts";
import { RemoteMirror } from "./remote-mirror.ts";
import { RemoteLinkClient, remoteExecutor, type QueueAction } from "./remote-link.ts";
import type { RemoteCommandKind } from "../../shared/api.ts";
import { MACHINE_ID_RE, ONLINE_MS, REMOTE_COMMAND_KINDS, REMOTE_PROTOCOL, SYNC_MAX_BYTES } from "../../shared/remote.ts";
import { Explore, MAX_SAVE_BYTES, rawType, resolveSafe } from "./explore.ts";
import { forgetAtlassianKeys } from "./atlassian.ts";
import { Atlassian } from "./atlassian-auth.ts";
import { hostedCallbackPath, sendCallbackPage } from "./oauth-signin.ts";
import { HOSTED_HIDDEN_PAGES, NOT_HOSTED, checkHostedRequest, hostedConfig } from "./hosted.ts";
import { ClaudeLogin } from "./claude-login.ts";
import { writePodStatus } from "./people/pod-status.ts";
import { GithubLogin, shouldSignOutAtStartup } from "./github-login.ts";
import { saveClient as saveGoogleClient } from "./people/google-login.ts";
import { Models } from "./models/index.ts";
import { isRoutedId, routeOf } from "./models/routes.ts";
import { UpdateCheck, updateCheckAllowed } from "./update-check.ts";
import { webManifest } from "./pwa.ts";
import { Onboarding } from "./onboarding.ts";

const DIST_DIR = path.join(DASHBOARD_DIR, "dist", "browser");
const VERSION = JSON.parse(fs.readFileSync(path.join(DASHBOARD_DIR, "package.json"), "utf-8")).version;
/** When this server process started: the page compares it to tell a restarted server from the old one. */
const STARTED_AT = new Date().toISOString();

const MAIN_WORKSPACE_PATH: string = WORKSPACE_ROOT;
const GIT_CACHE_TTL_MS = 3000;
const GIT_DIFF_MAX_BYTES = 512 * 1024;

const DASHBOARD_PORT = dashboardPort();
/** Hosted mode's settings (hosted.ts), or null when running on someone's own machine. */
const HOSTED = (() => {
  try { return hostedConfig(); } catch (e) { console.error(e.message); process.exit(1); }
})();
const screenshotsSubdir = () => workspaceConfig().worktrees.screenshots;
/**
 * How a run calls bin/dashboard.mjs: by the workspace's own engine folder when there is one
 * (a linked engine finds its workspace from there), absolute so it works from a worktree.
 * Forward slashes and quotes: the same text works in bash, PowerShell and cmd.
 */
const APPS_CLI = (() => {
  const inWorkspace = path.join(WORKSPACE_ROOT, ENGINE_FOLDER, "bin", "dashboard.mjs");
  const script = fs.existsSync(inWorkspace) ? inWorkspace : path.join(DASHBOARD_DIR, "bin", "dashboard.mjs");
  return `node "${script.replace(/\\/g, "/")}"`;
})();

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
};

function listScreenshots(workspacePath: string) {
  const dir = path.join(workspacePath, screenshotsSubdir());
  if (!fs.existsSync(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && IMAGE_CONTENT_TYPES[path.extname(e.name).toLowerCase()])
      .map((e) => {
        const stat = fs.statSync(path.join(dir, e.name));
        return { name: e.name, mtime: stat.mtimeMs, size: stat.size };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
}

// ------------------------------------------------------------------ git

const gitCache = new Map<string, { data: string; expires: number }>();

function execGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: GIT_DIFF_MAX_BYTES, timeout: 10000, windowsHide: true }, (err, stdout) => {
      if (err && !stdout) return reject(err);
      resolve(stdout || "");
    });
  });
}

async function execGitCached(args: string[], cwd: string) {
  const key = `${cwd}::${args.join(" ")}`;
  const cached = gitCache.get(key);
  if (cached && Date.now() < cached.expires) return cached.data;
  const data = await execGit(args, cwd);
  gitCache.set(key, { data, expires: Date.now() + GIT_CACHE_TTL_MS });
  return data;
}

/** Git repos in a workspace (see workspaces.ts): .worktree.json repos, the apps' repos, or "." for a monorepo. */
function listRepos(workspacePath: string): string[] {
  return workspaces.listRepos(workspacePath, appsConfig().apps);
}

/** The worktree's ticket: .worktree.json ticketId, else from its branch (native git worktrees). */
function readTicketId(workspacePath: string): string | null {
  const ws = listWorkspaces().find((w) => path.resolve(w.path) === path.resolve(workspacePath));
  return ws && ws.ticketId !== undefined ? ws.ticketId || null : workspaces.ticketOf(workspacePath, null, ticketInTextRe());
}

async function resolveMainRef(repoPath: string) {
  // origin/HEAD first: a repo whose base branch isn't main (develop, say) would otherwise be compared against a stale main.
  for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
    try {
      const out = await execGitCached(["rev-parse", "--verify", "--quiet", ref], repoPath);
      if (out.trim()) return ref;
    } catch {}
  }
  return null;
}

async function getRepoInfo(repoPath: string) {
  const mainRef = await resolveMainRef(repoPath);
  const [branchRaw, statusRaw, logRaw, aheadBehindRaw, branchDiffRaw] = await Promise.allSettled([
    execGitCached(["rev-parse", "--abbrev-ref", "HEAD"], repoPath),
    execGitCached(["status", "--porcelain=v1", "-u"], repoPath),
    execGitCached(["log", "--oneline", "--no-decorate", "-5"], repoPath),
    execGitCached(["rev-list", "--left-right", "--count", "@{u}...HEAD"], repoPath),
    mainRef ? execGitCached(["diff", "--name-status", `${mainRef}...HEAD`], repoPath) : Promise.resolve(""),
  ]);
  const ok = (r: PromiseSettledResult<string>) => (r.status === "fulfilled" ? r.value : "");
  const branch = ok(branchRaw).trim() || "unknown";

  // Uncommitted changes (working tree + staged + untracked) keyed by path.
  const fileMap = new Map<string, { status: string; source: string }>();
  for (const line of ok(statusRaw).split("\n")) {
    if (!line) continue;
    const code = line.substring(0, 2);
    let filePath = line.substring(3);
    if (code.trim().startsWith("R") && filePath.includes(" -> ")) filePath = filePath.split(" -> ").pop()!;
    const untracked = code === "??";
    fileMap.set(filePath, { status: untracked ? "??" : code.trim().charAt(0) || "M", source: untracked ? "untracked" : "uncommitted" });
  }
  // Committed on the branch; a file with both becomes "modified".
  for (const line of ok(branchDiffRaw).split("\n")) {
    if (!line) continue;
    const parts = line.split("\t");
    const filePath = parts[parts.length - 1];
    if (!filePath) continue;
    const existing = fileMap.get(filePath);
    if (existing) existing.source = "modified";
    else fileMap.set(filePath, { status: (parts[0] || "M").charAt(0), source: "committed" });
  }
  const changedFiles = [...fileMap.entries()].map(([file, info]) => ({ file, ...info })).sort((a, b) => a.file.localeCompare(b.file));

  const recentCommits: { hash: string; message: string }[] = [];
  for (const line of ok(logRaw).trim().split("\n")) {
    const i = line.indexOf(" ");
    if (i > 0) recentCommits.push({ hash: line.substring(0, i), message: line.substring(i + 1) });
  }
  const ab = ok(aheadBehindRaw).trim().split(/\s+/);
  return { branch, mainRef, changedFiles, recentCommits, behind: parseInt(ab[0], 10) || 0, ahead: parseInt(ab[1], 10) || 0 };
}

async function getWorkspaceGitInfo(workspacePath: string) {
  const repos = listRepos(workspacePath);
  const results: Record<string, any> = {};
  await Promise.all(repos.map(async (dir) => {
    try {
      results[dir] = await getRepoInfo(path.join(workspacePath, dir));
    } catch {
      results[dir] = { branch: "error", mainRef: null, changedFiles: [], recentCommits: [], ahead: 0, behind: 0 };
    }
  }));
  const repoPaths: Record<string, string> = {};
  for (const dir of repos) repoPaths[dir] = path.join(workspacePath, dir);
  return { repos: results, ticketId: readTicketId(workspacePath), _paths: repoPaths };
}

async function getFileDiff(workspacePath: string, repoDir: string, filePath: string) {
  if (filePath.includes("..") || path.isAbsolute(filePath)) return null;
  const repoPath = path.join(workspacePath, repoDir);
  if (!fs.existsSync(path.join(repoPath, ".git"))) return null;
  // Cumulative diff vs main: committed-on-branch + staged + unstaged for tracked files.
  const base = (await resolveMainRef(repoPath)) || "HEAD";
  try {
    const diff = await execGit(["diff", base, "--", filePath], repoPath);
    if (diff.trim()) return diff;
  } catch {}
  // Untracked: diff against /dev/null (exit 1 with a diff comes back via stdout).
  try {
    return await execGit(["diff", "--no-index", "--", "/dev/null", filePath], repoPath);
  } catch (e) {
    return e?.stdout || "";
  }
}

// ------------------------------------------------------------------ apps / workspaces

/**
 * Port an app's own instance uses in a workspace, or null if the worktree hasn't been
 * allocated ports yet. Main (and mainOnly apps everywhere) use apps.json's port; worktrees
 * read theirs from the ports file (workspace.json worktrees.portsFile).
 */
function portOf(ws: Ws, key: string): number | null {
  return workspaces.ownPort(ws, key, appsConfig().apps, workspaces.readPortsData(portsFile()), worktreeRoot());
}

/** The port a workspace's apps should use to reach `key` ("fallback": "main" aware). */
function resolvePort(ws: Ws, key: string, starting: Set<string> = new Set()) {
  return workspaces.resolvePort(ws, key, appsConfig().apps, {
    own: portOf, isUp: checkPort, starting, cloned: (w, k) => launcher.available(w, k),
  });
}

/** Give a worktree its port slot (only when workspace.json worktrees.ports is set). */
function ensurePorts(ws: Ws) {
  const rule = workspaceConfig().worktrees.ports;
  if (rule && ws.slug !== "main") workspaces.ensureSlot(portsFile(), ws, appsConfig().apps, rule, worktreeRoot());
}

/**
 * TCP probe on IPv4 and IPv6 loopback (some dev servers bind only ::1). Tries twice
 * before calling a port down: one slow answer on a busy machine isn't an outage.
 */
async function checkPort(port: number): Promise<boolean> {
  return (await probePort(port, 800)) || probePort(port, 1500);
}

function probePort(port: number, timeout: number): Promise<boolean> {
  const probe = (host: string) => new Promise<boolean>((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeout);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
    socket.once("error", () => { socket.destroy(); resolve(false); });
    socket.connect(port, host);
  });
  return probe("127.0.0.1").then((up) => up || probe("::1"));
}

/** Main workspace + every worktree: ports file, worktrees/<name>/.worktree.json, native git worktrees. */
function listWorkspaces(): Ws[] {
  return workspaces.listWorkspaces({
    root: MAIN_WORKSPACE_PATH,
    wtRoot: worktreeRoot(),
    portsData: workspaces.readPortsData(portsFile()),
    apps: appsConfig().apps,
    ticketInText: ticketInTextRe(),
  });
}

function workspaceBySlug(slug: unknown): Ws | null {
  return listWorkspaces().find((w) => w.slug === slug) || null;
}

/** Send to hosted's imports, by the bundle's hash (the import page polls; kept an hour). */
const importJobs = new Map<string, ImportRunJob & { at: number }>();
const IMPORT_JOB_ID = /^[0-9a-f]{16}$/;

function startImport(bundle: Buffer): ImportRunJob {
  for (const [k, j] of importJobs) if (Date.now() - j.at > 3600_000) importJobs.delete(k);
  const id = crypto.createHash("sha256").update(bundle).digest("hex").slice(0, 16);
  const seen = importJobs.get(id);
  if (seen && seen.state !== "failed") return seen; // posted again (a retry after a timeout): the same import
  const job: ImportRunJob & { at: number } = { id, state: "running", run: null, warnings: [], error: null, at: Date.now() };
  importJobs.set(id, job);
  importBundle(bundle, {
    workspaceRoot: MAIN_WORKSPACE_PATH,
    worktreeRoot: worktreeRoot(),
    runsDir: runs.runsDir,
    attachmentsRoot: attachments.root,
    claudeDir: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
    mainRepos: mainRepos(),
  }, isRoutedId).then(({ meta, warnings }) => {
    Object.assign(job, { state: "done", run: runs.get(meta.id) || meta, warnings });
  }, (e) => {
    Object.assign(job, { state: "failed", error: (e && e.message) || String(e) });
  });
  return job;
}

/** The main workspace's clones (absolute): repos.json's, the apps' repos, and the root itself if it's one. */
function mainRepos(): string[] {
  const out = new Set<string>();
  for (const r of readRepos(MAIN_WORKSPACE_PATH).repos) {
    const full = path.join(MAIN_WORKSPACE_PATH, r.relativePath);
    if (fs.existsSync(path.join(full, ".git"))) out.add(full);
  }
  for (const r of listRepos(MAIN_WORKSPACE_PATH)) out.add(path.resolve(MAIN_WORKSPACE_PATH, r));
  return [...out];
}

/** Runs as the Factory sees them: each with its ticket. The board shows the newest `limit`; limits are checked against all of them. */
function factoryRuns(limit = Infinity): FactoryRun[] {
  const wsTicket = new Map(listWorkspaces().map((w) => [w.slug, w.ticketId || null]));
  const now = Date.now();
  return runs.list().slice(0, limit).map((r) => ({
    // A later turn's `/implement X` names the ticket the run works on now, whatever it started as.
    id: r.id, ticket: r.implementingTicket || runTicket(r, wsTicket.get(r.workspace))?.id || null, status: r.status,
    costUsd: r.costUsd || 0, startedAt: r.startedAt, agent: r.agent || "claude", model: r.model,
    // durationMs grows when a turn ends: a turn still going counts from when it started.
    durationMs: (r.durationMs || 0) + (r.status === "running" && r.turnStartedAt ? Math.max(0, now - Date.parse(r.turnStartedAt)) : 0),
    implement: r.implementing === true || IMPLEMENT_PROMPT.test(String(r.prompt || "").trim()),
  }));
}

/** The Factory board: every work item's manifest in its column, with its ticket's runs. */
function factoryBoard() {
  const state = factoryConfigState(!isReader());
  const { manifests, errors } = readManifests();
  if (state.error) errors.unshift(state.error);
  // The board shows the newest; its metrics and the Approver's record count every one.
  return buildBoard(state.config, state.exists && !state.error, manifests, factoryRuns(500), errors, !isReader(),
    { manifests: readManifests(undefined, Infinity).manifests, runs: factoryRuns() });
}

/**
 * A repo's GitHub owner/name, for a repo name a manifest lists: repos.json's entry (by name or
 * path, from `defs`) gives its remote; when there's none, or it isn't a github.com address (a
 * shorthand or an alias), its clone's origin in the main workspace. A single-repo workspace is the
 * root itself. Null when neither is on github.com.
 */
async function githubSlugOf(repo: string, defs: RepoDef[]): Promise<string | null> {
  const slug = (remote: string | null) => {
    const key = remoteKey(remote || null);
    return key && key.startsWith("github.com/") && key.split("/").length === 3 ? key.slice("github.com/".length) : null;
  };
  const def = defs.find((r) => r.name === repo || r.relativePath === repo);
  const configured = slug(def?.remote ?? null);
  if (configured) return configured;
  const dir = def ? path.join(MAIN_WORKSPACE_PATH, def.relativePath)
    : repo === path.basename(MAIN_WORKSPACE_PATH) || repo === "." ? MAIN_WORKSPACE_PATH : path.join(MAIN_WORKSPACE_PATH, repo);
  return fs.existsSync(dir) ? slug((await execGit(["config", "--get", "remote.origin.url"], dir).catch(() => "")).trim()) : null;
}

/**
 * Factory PRs from GitHub, every few minutes. First the PRs on each ticket's branch that its
 * manifest doesn't have (the pipeline records a PR when it opens it, but a missed or skipped
 * `factory.mjs pr` would leave the card waiting at the merge gate for good, or in Done while a PR
 * is still open): prLookups picks at most MAX_PR_LOOKUPS repos, those that should have PRs first,
 * resolving owner/names only for those (repos.json read once, each repo once per cycle) and
 * starting with the ones the last cycles didn't reach (prLookupHistory), and
 * runPrLookups runs them a few at a time, giving up on the rest when gh is signed out or offline.
 * Then the states of the open rows: nothing else would notice a PR merging (or closing).
 */
let reconciling = false;
const prLookupHistory: PrLookupHistory = new Map();
async function reconcileFactoryPrs(): Promise<void> {
  if (reconciling || HOSTED || workspaceConfig().codeHost.kind !== "github") return;
  reconciling = true;
  try {
    const manifests = readManifests(undefined, Infinity).manifests;
    let defs: RepoDef[] = [];
    try { defs = readRepos(MAIN_WORKSPACE_PATH).repos; } catch {}
    const slugs = new Map<string, Promise<string | null>>();
    const slugOf = (r: string) => {
      if (!slugs.has(r)) slugs.set(r, githubSlugOf(r, defs).catch(() => null));
      return slugs.get(r)!;
    };
    const lookups = await prLookups(manifests, slugOf, { history: prLookupHistory });
    const results = await runPrLookups(lookups, (l: PrLookup) =>
      ghJson(["pr", "list", "--repo", l.slug, "--head", l.branch, "--state", "all", "--limit", "10", "--json", "url,number,state,createdAt,headRefName"]));
    const found = new Map<string, FoundPr[]>();
    for (const { item: l, result: rows } of results) {
      for (const p of Array.isArray(rows) ? rows : []) {
        const state = String(p?.state || "").toLowerCase();
        if (p?.headRefName !== l.branch || typeof p.url !== "string" || !["open", "merged", "closed"].includes(state)) continue;
        const list = found.get(l.ticket) || [];
        list.push({ repo: l.repo, url: p.url, number: Number.isInteger(p.number) ? p.number : null, state: state as FoundPr["state"], createdAt: typeof p.createdAt === "string" ? p.createdAt : null });
        found.set(l.ticket, list);
      }
    }
    for (const [ticket, prs] of found) await addDiscoveredPrs(ticket, prs).catch(() => {});
    for (const m of found.size ? readManifests(undefined, Infinity).manifests : manifests) {
      const open = m.prs.filter((p) => p.state !== "merged" && p.state !== "closed" && /^https:\/\/github\.com\//.test(p.url));
      if (!open.length) continue;
      const states: Record<string, "open" | "merged" | "closed"> = {};
      for (const p of open) {
        const v = await ghJson(["pr", "view", p.url, "--json", "state"]).catch(() => null);
        const s = v && String(v.state).toLowerCase();
        if (s === "merged" || s === "closed") states[p.url] = s;
      }
      if (Object.keys(states).length) await setPrStates(m.ticket, states).catch(() => {});
    }
    live.refresh("factory");
  } finally { reconciling = false; }
}
setInterval(() => { void reconcileFactoryPrs(); }, 5 * 60_000).unref();

/**
 * Who decides, for the gate audit trail: the signed-in person on a hosted dashboard; else the
 * workspace's git user.name (looked up again after a minute), else the OS user.
 */
let personCache: { at: number; name: string } | null = null;
function person(user: string | null): string {
  if (user) return user;
  if (personCache && Date.now() - personCache.at < 60_000) return personCache.name;
  let name = "";
  try { name = execFileSync("git", ["-C", MAIN_WORKSPACE_PATH, "config", "user.name"], { encoding: "utf-8", windowsHide: true, timeout: 5000 }).trim(); } catch {}
  name = name || (() => { try { return os.userInfo().username; } catch { return "someone"; } })();
  personCache = { at: Date.now(), name };
  return name;
}

/**
 * A ticket on the Factory board, as its pipeline recorded it (any tracker's id shape, not just this
 * workspace's pattern): it only has to name an existing manifest, which the callers check.
 */
function factoryTicketParam(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return s && s.length <= 200 && !/[\u0000-\u001f]/.test(s) ? s : null;
}

/** Tickets whose gate decision is being recorded (one at a time per ticket). */
const deciding = new Set<string>();
/** Tickets whose retro run was started here (lower-cased id → run id): one at a time. */
const retroRuns = new Map<string, string>();

/** PRs ("owner/name#n") an "Ask agent to change this" is posting for, and the run each last started: one writer per branch. */
const changing = new Set<string>();
const changeRuns = new Map<string, string>();


/**
 * What the factory would pull in now: the intake's tracker tickets that aren't in it yet, and
 * how many WIP slots are free. Read from the tracker each time (it's a pull, not the board).
 */
async function factoryIntake(): Promise<FactoryIntake> {
  const state = factoryConfigState(true);
  const cfg = state.config;
  const configured = cfg.intake.states.length > 0 || cfg.intake.labels.length > 0;
  const { manifests } = readManifests(undefined, Infinity);
  const runs = factoryRuns();
  const free = Math.max(0, cfg.limits.wip - inFlightTickets(manifests, runs).size);
  if (!state.exists || state.error || !cfg.enabled) return { configured, free, candidates: [], note: "The factory is off (Factory → Policy).", error: state.error };
  if (!configured) return { configured, free, candidates: [], note: "Intake has no states or labels: tickets come in only when sent by hand.", error: null };
  try {
    const tracker = trackers.get();
    // This person's tickets (and unassigned ones, when the policy says), asked of the tracker itself.
    const data = await tracker.issues({ ...deck.config().issues, states: cfg.intake.states, labels: cfg.intake.labels, open: true, query: "", assigned: cfg.intake.unassigned ? "me-or-none" : "me" });
    if (!data.connected) return { configured, free, candidates: [], note: "The tracker isn't connected (Issues).", error: data.error || null };
    const candidates = intakeCandidates(cfg, data.issues || [], manifests, runs, new Set(Object.keys(pulledTickets())));
    return { configured, free, candidates, note: null, error: data.error || null };
  } catch (e) { return { configured, free, candidates: [], note: null, error: (e as Error).message }; }
}

/** Tickets intake has pulled in (lower-cased id → when), kept in the ledger: each is pulled once, never again on its own. */
const PULLED_FILE = path.join(LEDGER_DIR, "factory-intake.json");
function pulledTickets(): Record<string, string> {
  try { const d = JSON.parse(fs.readFileSync(PULLED_FILE, "utf-8")); return d && typeof d === "object" ? d : {}; } catch { return {}; }
}
function notePulled(ticket: string): void {
  const all = pulledTickets();
  all[ticket.toLowerCase()] = new Date().toISOString();
  // The newest few thousand are plenty: older tickets are long in (or out of) the factory.
  const kept = Object.entries(all).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 5000);
  try { fs.mkdirSync(LEDGER_DIR, { recursive: true }); fs.writeFileSync(PULLED_FILE, JSON.stringify(Object.fromEntries(kept))); } catch {}
}

/**
 * Pulls tickets in: an implement run for each candidate, in the tracker's order, up to the free
 * WIP slots (or `max`). The factory's limits still apply to each launch; the first refusal stops it.
 */
let pulling = false;
async function pullIntake(max = Infinity, trigger = "factory"): Promise<{ started: { ticket: string; runId: string }[]; stopped: string | null }> {
  if (pulling) return { started: [], stopped: "Already pulling work in." };
  pulling = true;
  try {
    const intake = await factoryIntake();
    const started: { ticket: string; runId: string }[] = [];
    if (intake.error && !intake.candidates.length) return { started, stopped: intake.error };
    const cfg = factoryConfigState(true).config;
    const take = Math.min(intake.free, max);
    const left = () => intake.candidates.length - started.length;
    const skipped: string[] = [];
    const tracker = trackers.get();
    for (const c of intake.candidates) {
      if (started.length >= take) break;
      // An unassigned one is claimed on the tracker first: other people's dashboards see it's taken and leave it be.
      if (c.unassigned) {
        const claim = tracker.claim ? await tracker.claim(c.ticket).catch((e) => ({ ok: false, why: (e as Error).message })) : { ok: false, why: "this tracker can't assign tickets" };
        if (!claim.ok) { skipped.push(`${c.ticket} (${claim.why || "not claimed"})`); notePulled(c.ticket); continue; }
      }
      try {
        const run = launchRun({ presetId: deck.config().issues.implementPreset, args: { ticket: c.ticket }, options: { auto: cfg.mode === "autonomous" } }, trigger, { tagBotId: cfg.intake.bot || undefined });
        notePulled(c.ticket);
        started.push({ ticket: c.ticket, runId: run.id });
      } catch (e) {
        live.refresh("factory");
        return { started, stopped: `${(e as Error).message}${left() > 0 ? ` (${left()} still waiting)` : ""}` };
      }
    }
    live.refresh("factory");
    const also = skipped.length ? ` Not claimed: ${skipped.join(", ")}.` : "";
    const waiting = left() - skipped.length;
    if (waiting <= 0) return { started, stopped: also.trim() || null };
    return { started, stopped: `${waiting} more ${waiting === 1 ? "waits" : "wait"}: ${take < max ? "the WIP limit is full" : `only ${max} asked for`}.${also}` };
  } finally { pulling = false; }
}

/** The Factory's notices now (factoryNotices), from the board as it stands. */
let noticesCache: { at: number; notices: FactoryNotice[] } | null = null;
function currentNotices(): FactoryNotice[] {
  // The Inbox and the webhooks both ask: one computation every few seconds serves both.
  if (noticesCache && Date.now() - noticesCache.at < 10_000) return noticesCache.notices;
  const state = factoryConfigState(true);
  const { manifests } = readManifests(undefined, Infinity);
  const runs = factoryRuns();
  const board = buildBoard(state.config, state.exists && !state.error, manifests, runs);
  noticesCache = { at: Date.now(), notices: factoryNotices(state.config, manifests, board.items, runs) };
  return noticesCache.notices;
}

/**
 * Webhooks (factory.json notifications.webhooks): each new notice, once, to each webhook that
 * wants its event, as JSON with a Slack-style `text`. The ledger keeps what's been dealt with:
 * sent (every webhook took it), given up on (5 failed tries), or there already when webhooks
 * weren't on (the factory off, none set, or the first run): what happened then isn't sent later.
 */
const NOTIFIED_FILE = path.join(LEDGER_DIR, "factory-notified.json");
const WEBHOOK_TRIES = 5;
let notifying = false;
async function sendFactoryWebhooks(): Promise<void> {
  if (notifying || HOSTED) return;
  notifying = true;
  try {
    const state = factoryConfigState(true);
    const on = state.exists && !state.error && state.config.enabled;
    const hooks = on ? state.config.notifications.webhooks : [];
    type Seen = { at: string; tries?: number; done?: boolean };
    let seen: Record<string, Seen> | null = null;
    try { seen = JSON.parse(fs.readFileSync(NOTIFIED_FILE, "utf-8")); } catch {}
    const notices = on ? currentNotices() : [];
    const known: Record<string, Seen> = {};
    for (const [k, v] of Object.entries(seen || {})) known[k] = typeof v === "string" ? { at: v, done: true } : v;
    const now = new Date().toISOString();
    const pending = notices.filter((n) => !known[n.key]?.done);
    if (!seen || !hooks.length) {
      // Nobody to tell (or the first run): what's there now is the baseline.
      for (const n of pending) known[n.key] = { at: now, done: true };
    } else {
      const base = hostedUrl() || `http://localhost:${workspaceConfig().dashboard.port}`;
      const host = (u: string) => { try { return new URL(u).host; } catch { return "webhook"; } };
      for (const n of pending) {
        const link = `${base}/factory${n.ticket === "factory" ? "" : `?view=tickets&ticket=${encodeURIComponent(n.ticket)}`}`;
        const payload = JSON.stringify({ text: `${n.text} ${link}`, event: n.event, ticket: n.ticket, title: n.title, ticketUrl: n.url, severity: n.severity, at: n.at, link });
        let ok = true;
        for (const h of hooks.filter((x) => x.events.includes(n.event))) {
          const url = webhookTarget(h);
          if (!url) { console.warn(`Factory webhook: ${h.env ? `$${h.env} isn't set to an http(s) address` : "no address"}`); continue; }
          const sent = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: payload, signal: AbortSignal.timeout(10_000) })
            .then((r) => { if (!r.ok) console.warn(`Factory webhook ${host(url)}: HTTP ${r.status}`); return r.ok; })
            .catch((e) => { console.warn(`Factory webhook ${host(url)}: ${(e as Error).message}`); return false; });
          ok &&= sent;
        }
        // A failure is tried again next time, a few times; then it's given up on (still in the log above).
        const tries = (known[n.key]?.tries || 0) + 1;
        known[n.key] = { at: now, tries, done: ok || tries >= WEBHOOK_TRIES };
      }
    }
    // Keep everything still current, and the newest of the rest.
    const current = new Set(notices.map((n) => n.key));
    const kept = Object.entries(known).sort((a, b) => Number(current.has(b[0])) - Number(current.has(a[0])) || b[1].at.localeCompare(a[1].at)).slice(0, Math.max(5000, current.size));
    fs.mkdirSync(LEDGER_DIR, { recursive: true });
    fs.writeFileSync(NOTIFIED_FILE, JSON.stringify(Object.fromEntries(kept)));
  } catch (e) { console.warn(`Factory webhooks: ${(e as Error).message}`); }
  finally { notifying = false; }
}
setInterval(() => { void sendFactoryWebhooks(); }, 30_000).unref();

/** intake.auto: pull work in every intake.everyMinutes while the factory is on (checked each minute). */
let lastAutoPull = 0;
setInterval(() => {
  // A hosted dashboard serves one person and doesn't own the team's line: only a workspace's own dashboard pulls.
  if (HOSTED) return;
  const state = factoryConfigState(true);
  const c = state.config;
  if (!state.exists || state.error || !c.enabled || !c.intake.auto) return;
  if (Date.now() - lastAutoPull < c.intake.everyMinutes * 60_000) return;
  lastAutoPull = Date.now();
  pullIntake(Infinity, "factory-intake").then((r) => { if (r.started.length) console.log(`Factory intake: started ${r.started.map((s) => s.ticket).join(", ")}`); }).catch(() => {});
}, 60_000).unref();

/** Why the factory's policy won't start an implement run for this prompt's ticket, or null. */
function factoryBlocker(prompt: string): string | null {
  const text = String(prompt || "").trim();
  if (!IMPLEMENT_PROMPT.test(text)) return null;
  const ticket = implementTicket(text);
  if (!ticket) return null;
  const state = factoryConfigState(true);
  if (!state.exists || state.error || !state.config.enabled) return null;
  return factoryLaunchBlocker(state.config, true, ticket, readManifests(undefined, Infinity).manifests, factoryRuns());
}

/**
 * Carries a ticket on after a person approves a gate. The run that stopped at the gate takes the
 * approval as a reply, so it keeps its context (review findings, why it chose what it did, the
 * person's note) and the ticket stays on one run. A new implement run when there's none to continue,
 * or it can't take a reply right now (409).
 */
function carryTicketOn(ticket: string, auto: boolean, gate: FactoryGateId, by: string, note: string | null): { run: RunMeta; continued: boolean } {
  const presetId = deck.config().issues.implementPreset;
  const preset = deck.preset(presetId);
  const last = preset ? gateContinuation(factoryRuns(), ticket) : null;
  if (last) {
    const prompt = deck.renderPrompt(preset, { ticket }, { auto });
    const blocker = factoryBlocker(prompt);
    if (blocker) throw httpError(429, blocker);
    try {
      return { run: replyToRun(last.id, { text: gateApprovalReply(prompt, gate, by, note) }), continued: true };
    } catch (e) {
      if ((e as { status?: number }).status !== 409) throw e;
    }
  }
  return { run: launchRun({ presetId, args: { ticket }, options: { auto } }, "factory"), continued: false };
}

/** The worktree a run worked in (the run page's rule) and its repos, or null for a run that stayed in main. */
function runWorktree(meta: RunMeta, events: RunEvent[]): RunWorktree | null {
  const all = listWorkspaces().map((w) => ({ slug: w.slug, path: w.path, _ticketId: w.ticketId || null }));
  const own = all.find((w) => w.slug === meta.workspace);
  const ws = runWorkspace(meta, all, events, runTicket(meta, own?._ticketId)?.id);
  if (!ws || ws.slug === "main") return null;
  return { path: ws.path, repos: listRepos(ws.path).map((r) => path.join(ws.path, r)) };
}

async function appStatus(ws: Ws, key: string) {
  const meta = appsConfig().apps[key];
  const port = portOf(ws, key);
  // An app with no port in apps.json (a worker) counts as running while the process we started is alive.
  const running = port ? await checkPort(port) : !meta.port && !!launcher.runningPid(ws, key);
  const job = launcher.busy(ws.slug, key);
  // A worktree app that falls back to main and isn't running here: its dependents use main's.
  // Shown when main's is up (it's what they use) or the app isn't cloned here (it's the only one).
  let fallback = null;
  if (ws.slug !== "main" && meta.fallback === "main" && !running && meta.port) {
    const mainUp = await checkPort(meta.port);
    if (mainUp || !launcher.available(ws, key)) fallback = { port: meta.port, running: mainUp };
  }
  return {
    fallback,
    key,
    name: meta.name,
    type: meta.type,
    group: meta.group,
    port,
    url: port ? `${meta.https ? "https" : "http"}://localhost:${port}` : null,
    running,
    repo: meta.workDir || meta.dir, // the folder "Make changes" names (an app in a sub-folder: that sub-folder)
    available: launcher.available(ws, key),
    busy: job ? job.label : null,
    blockedBy: (machine.cache && machine.cache.blocked[key]) || [],
  };
}

/** A main-workspace app this worktree relies on: it shares a stack with an app cloned here. */
function borrowed(ws: Ws, key: string): boolean {
  return Object.values(appsConfig().stacks).some((s) => s.apps.includes(key) && s.apps.some((k) => k !== key && launcher.available(ws, k)));
}

async function getStatus() {
  const apps = appsConfig().apps;
  const workspaces = await Promise.all(listWorkspaces().map(async (ws) => {
    // Main shows every app (unavailable ones as "not cloned"); a worktree only its cloned, non-mainOnly apps.
    const keys = ws.slug === "main"
      ? Object.keys(apps)
      : Object.keys(apps).filter((k) => !apps[k].mainOnly && (launcher.available(ws, k) || (launcher.fromMain(ws, k) && borrowed(ws, k))));
    return {
      name: ws.name, slug: ws.slug, path: ws.path,
      apps: await Promise.all(keys.map((k) => appStatus(ws, k))),
      screenshots: listScreenshots(ws.path),
      _ticketId: ws.ticketId || null,
    };
  }));
  return { workspaces, timestamp: new Date().toISOString() };
}

/** One probe pass at a time: callers that arrive while one is running share its result. */
let statusInFlight: Promise<Awaited<ReturnType<typeof getStatus>>> | null = null;
function sharedStatus() {
  return (statusInFlight ||= getStatus().finally(() => { statusInFlight = null; }));
}

// ------------------------------------------------------------------ services

fs.mkdirSync(LEDGER_DIR, { recursive: true });
const usage = new Usage(path.join(LEDGER_DIR, "usage-snapshots.jsonl"));
const usageHistory = new UsageHistory();
usageHistory.refresh().catch(() => {}); // first scan in the background so the Usage page opens fast
const runChanges = new RunChanges(path.join(LEDGER_DIR, "runs"));
const attachments = new Attachments(LEDGER_DIR);
const linkTokens = new LinkTokens(LEDGER_DIR);
/**
 * Remote control, hosted side: the runs a linked computer mirrors here (remote-mirror.ts). Null on
 * a computer, so every use is behind HOSTED. A change goes out as the run (unless a pod-local run
 * has its id: that one wins); the runs list refreshes only when the set of mirrored runs changes,
 * else on its own cadence. Each link's online state goes on its own topic, `remote-links`, so a
 * heartbeat doesn't resend the runs list. DASHBOARD_TEST_REMOTE_ONLINE_MS is for tests only (hosted.test.ts):
 * it shortens how long a computer counts as online after its last sync (ONLINE_MS, a minute).
 * Only a shorter positive value is taken: anything else (unset, junk, longer) leaves ONLINE_MS,
 * so it can never lengthen the one-computer-at-a-time hold.
 */
const testOnlineEnv = Number(process.env.DASHBOARD_TEST_REMOTE_ONLINE_MS);
const testOnlineMs = testOnlineEnv > 0 && testOnlineEnv < ONLINE_MS ? testOnlineEnv : undefined;
const mirror = HOSTED
  ? new RemoteMirror(LEDGER_DIR, Date.now, {
      onChange: (meta) => { if (!runs.get(meta.id)) live.publish("run", meta); },
      onListChange: () => { live.refresh("runs"); },
      onLinksChange: () => { live.refresh("remote-links"); },
      onlineMs: testOnlineMs,
    })
  : null;
/** Remote control, local side: the link to this person's hosted dashboard (hosted-link.ts). */
const hostedLink = new HostedLink(LEDGER_DIR, () => hostedUrl());
const live = new LiveHub(); // topics registered once every service exists, below
/** Is there a newer Natterjack release (update-check.ts)? Never in a hosted container. */
const updateCheck = new UpdateCheck({ current: VERSION, enabled: () => !HOSTED && updateCheckAllowed() && workspaceConfig().dashboard.updateCheck });
updateCheck.start();
const meetingTickets = new MeetingTickets(LEDGER_DIR);
/**
 * Remote control, local side: mirrors runs up the link and runs the commands typed on the hosted
 * dashboard (remote-link.ts). Declared before RunManager, whose constructor already calls
 * onChange; made just after it. Null when hosted.
 */
let remoteLink: RemoteLinkClient | null = null;
const runs = new RunManager(LEDGER_DIR, {
  onFinish: (meta) => {
    usage.invalidate(); live.refresh("runs"); live.refresh("overview"); live.refresh("routines"); // a finished turn moves the meters and preset stats
    // A meeting's Ask run lists the tickets it created in its outputs: record them against the meeting.
    if (meta.trigger === "meetings" && meta.meetingId) recordRunTickets(meetingTickets, meta, attachments.output(meta.id, TICKETS_FILE));
    autoCreateBotRoutine(meta);
  },
  onTurnStart: (meta) => { runChanges.snapshot({ ...meta }).catch(() => {}); },
  onChange: (meta) => {
    live.publish("run", meta); // one run, not the whole list: a live run saves every 1.5 s
    if (meta.watch) live.refresh("routines"); // the Loops page lists every run with a watch on
    remoteLink?.noteChange(meta);
  },
  onEvent: (meta, ev, index) => remoteLink?.noteEvent(meta, ev, index),
  // Messages queued during a turn go out under the same limits as a reply you send.
  queueGate: (meta) => ({ blocker: launchBlocker(meta.agent, meta.model), budgetUsd: deck.config().limits.runBudget ? undefined : null }),
  attachments,
  // Runs start and stop apps through this dashboard (bin/dashboard.mjs apps), so they outlive the turn.
  appsCli: () => (HOSTED || !appsConfig().configured ? null : APPS_CLI),
  workspaceRoot: MAIN_WORKSPACE_PATH,
});
if (!HOSTED) {
  remoteLink = new RemoteLinkClient({
    link: hostedLink,
    runs,
    // A command typed on the hosted dashboard goes through the same run actions as the run page's
    // POSTs (their limits included); refused while the switch is off.
    execute: remoteExecutor({
      has: (id) => !!runs.get(id),
      reply: replyToRun,
      queue: queueAction,
      planMode: setRunPlanMode,
      cancel: cancelRun,
    }, () => hostedLink.remoteControl()),
    ledgerDir: LEDGER_DIR,
  });
  remoteLink.start(); // only when the switch is on
}
const deck = new Deck(MAIN_WORKSPACE_PATH, path.join(LEDGER_DIR, "settings.json"));

/** Delete done runs' attachments after keepAttachmentsDays (at start, then every 6 hours). */
function cleanupAttachments() {
  try {
    const removed = attachments.cleanup((id) => runs.get(id), (id) => runs.live.has(id), deck.config().limits.keepAttachmentsDays);
    for (const id of removed) runs.markAttachmentsRemoved(id);
  } catch { /* best effort */ }
}
cleanupAttachments();
setInterval(cleanupAttachments, 6 * 3600 * 1000).unref();

// ------------------------------------------------------------------ sessions from a terminal

/** The workspace (slug) a folder belongs to: the deepest workspace or worktree it's in, else main. */
function workspaceOfFolder(dir: string, all: Ws[] = listWorkspaces()): string {
  const hit = all.filter((w) => isInside(w.path, dir)).sort((a, b) => b.path.length - a.path.length)[0];
  return hit ? hit.slug : "main";
}

/**
 * Other folders whose sessions are listed too (Settings, Sessions from other folders), kept in
 * <ledger>/session-folders.json: personal, since paths differ from one computer to the next.
 */
const SESSION_FOLDERS = path.join(LEDGER_DIR, "session-folders.json");
const MAX_SESSION_FOLDERS = 20;
function sessionFolders(): SessionFolder[] {
  try {
    const raw = JSON.parse(fs.readFileSync(SESSION_FOLDERS, "utf-8"));
    return (Array.isArray(raw?.folders) ? raw.folders : [])
      .filter((f: any) => f && typeof f.path === "string" && path.isAbsolute(f.path))
      .map((f: any) => ({ path: f.path, auto: !!f.auto, autoSince: f.auto && Number(f.autoSince) ? Number(f.autoSince) : null }));
  } catch { return []; }
}
/** Saves the list as sent (each an absolute folder that exists, outside the workspace); auto keeps when it was first turned on. */
function saveSessionFolders(input: unknown): SessionFolder[] {
  if (!Array.isArray(input)) throw httpError(400, "Expected a list of folders.");
  if (input.length > MAX_SESSION_FOLDERS) throw httpError(400, `Up to ${MAX_SESSION_FOLDERS} folders.`);
  const before = new Map(sessionFolders().map((f) => [path.resolve(f.path).toLowerCase(), f]));
  const roots = listWorkspaces().map((w) => w.path);
  const out: SessionFolder[] = [];
  for (const f of input as any[]) {
    const p = typeof f?.path === "string" ? f.path.trim() : "";
    if (!p || !path.isAbsolute(p)) throw httpError(400, `${p || "A folder"} isn't a full path.`);
    const key = path.resolve(p).toLowerCase();
    // One saved before is kept even while it's missing (an unplugged drive): it mustn't block every other change.
    let isDir = before.has(key);
    try { isDir = fs.statSync(p).isDirectory(); } catch {}
    if (!isDir) throw httpError(400, `${p} isn't a folder on this computer.`);
    if (roots.some((r) => isInside(r, p))) throw httpError(400, `${p} is part of this workspace already.`);
    // A folder holding the workspace (or a whole drive) would list, and auto-open, the workspace's own sessions too.
    if (roots.some((r) => isInside(p, r))) throw httpError(400, `${p} holds this workspace: choose the folder of the other project itself.`);
    if (out.some((o) => path.resolve(o.path).toLowerCase() === key)) continue;
    const auto = !!f.auto;
    const was = before.get(key);
    out.push({ path: path.resolve(p), auto, autoSince: auto ? (was?.auto && was.autoSince) || Date.now() - TERMINAL_QUIET_MS : null });
  }
  fs.writeFileSync(SESSION_FOLDERS, JSON.stringify({ folders: out }, null, 2));
  return out;
}

/** The other folder (Settings) a session's folder is in, or null when it's the workspace's. */
function outsideFolder(cwd: string, folders: SessionFolder[], all: Ws[]): string | null {
  if (all.some((w) => isInside(w.path, cwd))) return null;
  return folders.filter((f) => isInside(f.path, cwd)).sort((a, b) => b.path.length - a.path.length)[0]?.path ?? null;
}

/** Claude Code sessions started in this workspace, its worktrees, or `folders` (sessions.ts) that aren't runs here. */
function terminalSessions(all: Ws[], opts: { since?: number; startedSince?: number; limit?: number; exclude?: Set<string>; folders?: SessionFolder[] } = {}): SessionInfo[] {
  return listTerminalSessions({
    claudeDir: claudeDir(),
    roots: [...all.map((w) => w.path), ...(opts.folders ?? sessionFolders()).map((f) => f.path)],
    exclude: new Set([...runs.list().map((r) => r.sessionId), ...(opts.exclude || [])]),
    since: opts.since ?? Date.now() - 30 * 86_400_000,
    startedSince: opts.startedSince,
    limit: opts.limit ?? 50,
  });
}

/** One of the listed sessions by id, found again here, never from a path the client sent. */
function listedSession(sessionId: string, all: Ws[], folders: SessionFolder[]): SessionInfo {
  const s = findSession({ claudeDir: claudeDir(), roots: [...all.map((w) => w.path), ...folders.map((f) => f.path)], sessionId });
  if (!s) throw httpError(404, "That session isn't one of this workspace's, or of the folders chosen in Settings.");
  return s;
}

/** Take a session over as a run (Open here): it keeps working where it is. */
function adoptSession(sessionId: string): RunMeta {
  const all = listWorkspaces();
  const folders = sessionFolders();
  const s = listedSession(sessionId, all, folders);
  const meta = runs.adopt(s, workspaceOfFolder(s.cwd, all), "terminal", outsideFolder(s.cwd, folders, all));
  live.refresh("runs");
  return meta;
}

/**
 * Move a session from another folder into this workspace (Move here): a copy under a new session
 * id, carried on in the main workspace from now on; the original stays in its folder.
 */
function moveSession(sessionId: string): RunMeta {
  const all = listWorkspaces();
  const folders = sessionFolders();
  const s = listedSession(sessionId, all, folders);
  if (!outsideFolder(s.cwd, folders, all)) throw httpError(400, "That session is this workspace's already: open it instead.");
  const moved = runs.list().find((r) => r.movedFrom?.session === s.sessionId);
  if (moved) throw httpError(409, `That session was moved here already: "${moved.label}".`);
  const copy = forkSession(s, MAIN_WORKSPACE_PATH, claudeDir(), crypto.randomUUID());
  try {
    const meta = runs.moveIn(copy, { workspace: "main", cwd: MAIN_WORKSPACE_PATH, fromCwd: s.cwd, fromSession: s.sessionId });
    live.refresh("runs");
    return meta;
  } catch (e) {
    fs.rmSync(copy.file, { force: true });
    fs.rmSync(path.join(path.dirname(copy.file), copy.sessionId), { recursive: true, force: true });
    throw e;
  }
}

/**
 * Every 30 s, on a computer: what was said in an adopted run's terminal session since is added to
 * the run (so Remote control sends it up too). With limits.adoptSessions on, sessions started in the
 * workspace since it was turned on (at most a day back) become runs by themselves, and so do those
 * in an other folder whose `auto` is on, since it was.
 */
let sessionSweeping = false;
/**
 * When auto-adopt was turned on (ms), kept in <ledger>/adopt-sessions.json so a restart (or a
 * dashboard started after the terminal) doesn't skip sessions begun meanwhile. Gone while it's off.
 */
const ADOPT_STATE = path.join(LEDGER_DIR, "adopt-sessions.json");
function adoptingSince(on: boolean): number | null {
  let since: number | null = null;
  try { since = Number(JSON.parse(fs.readFileSync(ADOPT_STATE, "utf-8")).since) || null; } catch {}
  if (!on) { if (since !== null) fs.rmSync(ADOPT_STATE, { force: true }); return null; }
  if (since === null) {
    since = Date.now() - TERMINAL_QUIET_MS;
    try { fs.writeFileSync(ADOPT_STATE, JSON.stringify({ since })); } catch {}
  }
  return since;
}
/** Sessions auto-adopt doesn't take: too big ones (for the life of the process) and deleted runs' (kept in ADOPT_DELETED). */
const adoptRefused = new Set<string>();
/** Session ids of deleted adopted runs, newest last, so a restart doesn't adopt them again. */
const ADOPT_DELETED = path.join(LEDGER_DIR, "adopt-deleted.json");
const ADOPT_DELETED_MAX = 2000;
try { for (const id of JSON.parse(fs.readFileSync(ADOPT_DELETED, "utf-8"))) if (typeof id === "string") adoptRefused.add(id); } catch { /* none yet */ }
function rememberDeletedSessions(ids: string[]): void {
  if (!ids.length) return;
  let kept: string[] = [];
  try { kept = JSON.parse(fs.readFileSync(ADOPT_DELETED, "utf-8")).filter((x: unknown) => typeof x === "string"); } catch {}
  const all = [...new Set([...kept, ...ids])].slice(-ADOPT_DELETED_MAX);
  try { fs.writeFileSync(ADOPT_DELETED, JSON.stringify(all)); } catch { /* best effort: this process still refuses them */ }
}
function sweepSessions() {
  if (HOSTED || sessionSweeping) return;
  sessionSweeping = true;
  try {
    // Every adopted run, however old, whose session was written since it was last read.
    for (const r of runs.list()) {
      const from = r.adoptedFrom;
      if (!from) continue;
      let mtime = 0;
      try { mtime = fs.statSync(from.file).mtimeMs; } catch { continue; }
      if (mtime > (from.readAt ?? 0)) { try { runs.absorbTerminal(r.id); } catch { /* next sweep */ } }
    }
    const all = listWorkspaces();
    const day = Date.now() - 86_400_000;
    // Where new sessions are taken by themselves, and since when: the workspace, and each auto folder.
    const scopes: { roots: Ws[]; folders: SessionFolder[]; since: number }[] = [];
    const ws = adoptingSince(!!deck.config().limits.adoptSessions);
    if (ws !== null) scopes.push({ roots: all, folders: [], since: Math.max(ws, day) });
    for (const f of sessionFolders()) if (f.auto) scopes.push({ roots: [], folders: [f], since: Math.max(f.autoSince || Date.now(), day) });
    let added = false;
    const folders = sessionFolders();
    for (const scope of scopes) {
      // New sessions only: an old one picked up again (claude --resume) is opened with From terminal.
      for (const s of terminalSessions(scope.roots, { since: scope.since, startedSince: scope.since, limit: 20, exclude: adoptRefused, folders: scope.folders })) {
        // One too big to take (over 64 MB) is left for From terminal, which says why, rather than tried every 30 s.
        try { runs.adopt(s, workspaceOfFolder(s.cwd, all), "terminal:auto", outsideFolder(s.cwd, folders, all)); added = true; }
        catch (e: any) { if (e?.status === 413) adoptRefused.add(s.sessionId); /* else (a read while it's written): next sweep */ }
      }
    }
    if (added) live.refresh("runs");
  } catch { /* best effort */ }
  finally { sessionSweeping = false; }
}
setInterval(sweepSessions, 30_000).unref();
// The Factory's notices join the Inbox (Home → Needs you), unless the policy turns that off.
const inbox = new Inbox(runs, () => {
  const state = factoryConfigState(true);
  if (!state.exists || state.error || !state.config.enabled || !state.config.notifications.inbox) return [];
  return currentNotices().filter((n) => n.event !== "merged").map((n) => ({
    kind: `factory-${n.event}`, severity: n.severity, title: n.text, detail: n.ticket === "factory" ? "Factory" : `Factory · ${n.ticket}`, at: n.at,
    route: "/factory", query: n.ticket === "factory" ? {} : { view: "tickets", ticket: n.ticket },
  }));
});
const reviews = new Reviews({
  ledgerDir: LEDGER_DIR,
  // The ticket a PR names (title or branch), read as the person; a guide's Intent starts from it.
  ticket: async (text) => {
    const id = text.match(ticketInTextRe())?.[0];
    const tracker = trackers.get();
    if (!id || !tracker.status().connected) return null;
    const t = await tracker.issue(id);
    return { id, title: t.title || "", url: t.url || tracker.issueUrl(id) || "", description: t.description || "" };
  },
});
// Connect to Atlassian: Jira and Confluence read as the person who signed in. Hosted, sign-in comes back to the dashboard's own address.
const atlassian = new Atlassian(LEDGER_DIR, { hosted: !!HOSTED, publicOrigin: HOSTED ? HOSTED.publicOrigin : null });
const atlassianAuth = () => atlassian.get();
const trackers = new Trackers(LEDGER_DIR, atlassianAuth);
const meetings = new Meetings(undefined, { ledgerDir: LEDGER_DIR, hosted: !!HOSTED, publicOrigin: HOSTED ? HOSTED.publicOrigin : null });
const meetingLinks = new MeetingTicketLinks(meetingTickets);
// The Standup page: the tracker, the code host (sharing the inbox's PR items), the ledger and the meeting tool, as the person.
const standup = new Standup({
  ledgerDir: LEDGER_DIR,
  tracker: () => { const c = trackers.config(); return c.configured && c.supported ? { tracker: trackers.get(), label: c.label } : null; },
  codeHost: () => workspaceConfig().codeHost,
  // Wait for a due refresh: its searches must be done (and their rate-limit errors known) before the Standup page sends its own.
  inbox: (force) => inbox.get(force, true),
  gh: ghJson,
  runs: () => runs.list(),
  meetings: () => meetings.get(),
});
const machine = new Machine(MAIN_WORKSPACE_PATH, { hosted: !!HOSTED });
const claudeLogin = new ClaudeLogin();
const githubLogin = new GithubLogin({ signing: !!HOSTED });
const docSites = new DocSites(MAIN_WORKSPACE_PATH);
const docsProviders = new DocsProviders(() => ({ ledgerDir: LEDGER_DIR, issues: workspaceConfig().issues, atlassian: atlassianAuth }));
/** A new or dropped Atlassian sign-in: what was read with the old one (the board, Confluence spaces, a meeting's tickets) is read again. */
function atlassianChanged() {
  trackers.reset();
  docsProviders.reset();
  meetingLinks.clear();
}
const snapshotSources = new SnapshotSources(() => ({ ledgerDir: LEDGER_DIR, issues: workspaceConfig().issues }));
// The role assigned on the People page (DASHBOARD_ROLE), if any: in effect, and theirs to see but not change.
const ROLE_LOCK = ((ws) => lockedRole(ws.rolesConfigured ? ws.roles : []))(workspaceConfig());
// The access assigned there (DASHBOARD_ACCESS: full or read), separate from the role; locked the same way.
const ACCESS_LOCK = lockedAccess();
// Someone's hidden skills and output style follow workspace.json roles if they changed while the dashboard was down.
reapplyProfile(LEDGER_DIR, MAIN_WORKSPACE_PATH, undefined, ROLE_LOCK, ACCESS_LOCK);
// Hosted, someone whose checks no longer offer the GitHub sign-in (their access or role changed) loses the
// one they had: refusing new sign-ins isn't enough, since the token on /data would still push for their runs.
// Signing out removes it and their signing key; runs fall back to the read token (GIT_TOKEN).
// Only with gh and git config of its own (the image's): a hosted engine on a laptop mustn't sign the laptop out.
{
  const startup = shouldSignOutAtStartup({
    hosted: !!HOSTED,
    offersGithubSignIn: !!HOSTED && resolvedSpecs(MAIN_WORKSPACE_PATH, { hosted: true }).specs.some((s) => s.hostedSignIn === "github"),
    env: process.env,
  });
  if (startup.skipped) console.log(startup.skipped);
  if (startup.signOut) githubLogin.logout().then((r) => { if (r.ok) console.log("Signed out of GitHub: this dashboard's access no longer includes it."); }, () => {});
}

const isReader = () => readProfile(LEDGER_DIR).profile === "reader";

function profileInfo(): ProfileInfo {
  const ws = workspaceConfig();
  const p = readProfile(LEDGER_DIR, ws.roles);
  return {
    profile: p.profile,
    role: p.current.id,
    chosen: p.chosen,
    roleChosen: p.roleChosen,
    roleLocked: !!ROLE_LOCK,
    configured: ws.rolesConfigured,
    // Their own outputStyle in settings.local.json wins over the role's.
    styleApplied: !p.current.outputStyle || p.outputStyle === p.current.outputStyle,
    roles: ws.roles,
    ...accessInfo(p, ACCESS_LOCK),
  };
}

/** repos.json's snapshot source (null when there's no snapshot block); an unknown kind is a 400. */
function snapshotSource(): SnapshotSource | null {
  const cfg = readRepos(MAIN_WORKSPACE_PATH).snapshot;
  if (!cfg) return null;
  try { return snapshotSources.get(cfg); } catch (e) { throw httpError(400, e.message); }
}

/** Publish now: a developer, connected to a source that takes uploads; else a 4xx saying which. */
function publishableSource(): SnapshotSource {
  if (isReader()) throw httpError(403, "Publishing needs full access; yours is read-only.");
  const source = snapshotSource();
  if (!source) throw httpError(400, "repos.json has no snapshot source.");
  if (!source.upload) throw httpError(400, `The ${source.label} source is download-only; publish to it from CI.`);
  if (!source.status().connected) throw httpError(400, `Connect ${source.label} first.`);
  return source;
}

/** The last plan shown in Publish now's confirmation: publish uploads exactly that, if it's recent. */
let pendingPlan: { id: string; at: number; plan: PublishPlan } | null = null;
const PLAN_TTL_MS = 15 * 60_000;

/** An external docs source and its provider, or a 404 (unknown source / no adapter for its provider). */
function externalDocs(key: unknown) {
  const source = docSources().sources.find((s) => s.key === String(key || ""));
  const provider = docsProviders.get(source);
  if (!source || !provider) throw httpError(404, `No searchable docs source ${String(key || "")}`);
  return { source, provider };
}

/** Provider failures reach the browser as 502 (the service), except bad input (400) and "connect first" (409). */
async function viaProvider<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e && e.status === 400) throw httpError(400, e.message);
    if (e && (e.status === 401 || e.status === 403)) throw httpError(409, e.message);
    throw httpError(502, (e && e.message) || "The docs service failed.");
  }
}

/** A meeting id from a request, or null if it isn't one. */
function meetingIdParam(v: unknown): string | null {
  const id = String(v ?? "").trim();
  return MEETING_ID_RE.test(id) ? id : null;
}

/**
 * Answer with what a meetings call returns. The meeting tool's errors keep their meaning
 * (meetingsErrorStatus: 401 connect again, 403 missing scope, 404/400 as the tool said, 429,
 * else 502, unreachable included; always with the tool's code); anything else (bad input,
 * a refused launch) keeps its own status.
 * Messages are written by the adapter and never carry the token.
 */
async function sendMeetings(res: http.ServerResponse, fn: (source: MeetingSource) => Promise<unknown>, ok = 200) {
  const source = meetings.get();
  if (!source) return sendError(res, 404, "No meeting tool is configured (.claude/dashboard/meetings.json).");
  let out: unknown;
  try { out = await fn(source); } catch (e) {
    const status = meetingsErrorStatus(e);
    if (status === null) throw e;
    return sendJson(res, { error: e.message, code: e.code }, status);
  }
  return sendJson(res, out, ok);
}

/**
 * Ask an agent about a meeting: the meeting with the tracker it may create tickets in, and its
 * transcript as a file attached to the run (staged here, then claimed by the run like an upload).
 */
async function meetingAsk(source: MeetingSource, id: string, body: Record<string, any>): Promise<RunMeta> {
  const tcfg = trackers.config();
  // The ticket skill's file too, when the workspace has it: Copilot and Codex don't load a skill by name.
  const skillName = meetingsTicketSkill(meetings.dir);
  const ticketSkill = skillName ? { name: skillName, file: findSkill(MAIN_WORKSPACE_PATH, skillName)?.rel ?? null } : null;
  const { request, file } = await meetingAskLaunch(source, id, { kind: tcfg.kind, label: tcfg.label, teams: deck.config().issues.teams || [] }, body, ticketSkill);
  return launchWithFile(request, file, {
    stage: (name, data) => attachments.stage(name, data),
    launch: (r) => launchRun(r, "meetings"),
    unstage: (staged) => attachments.unstage(staged),
  });
}

async function externalDocsStatus(key: unknown) {
  const { source, provider } = externalDocs(key);
  const st = provider.status();
  let spaces = [], error = null;
  if (st.connected) {
    try { spaces = await provider.spaces(); } catch (e) { error = e.message; }
  }
  return {
    site: source.key, name: source.name, provider: provider.kind, label: provider.label, url: source.url || null,
    ...st, help: st.connected ? null : provider.connectHelp(), spaces, error,
  };
}

/** "copilot" or "codex" from a request (Claude's servers are /api/connections). */
function otherAgent(v: unknown): OtherAgent {
  if (v === "copilot" || v === "codex") return v;
  throw httpError(400, "agent must be copilot or codex");
}

/** An agent's own MCP servers, and Claude's that it doesn't have yet (Copy from Claude). */
async function agentConnections(agent: OtherAgent) {
  const servers = await listAgentServers(agent, MAIN_WORKSPACE_PATH);
  const have = new Set(servers.map((s) => s.name.toLowerCase()));
  const fromClaude = (await claudeServersToCopy(MAIN_WORKSPACE_PATH).catch(() => []))
    // Copilot already reads the workspace's .mcp.json.
    .filter((s) => !(agent === "copilot" && s.from === "workspace"))
    .map((s) => ({ name: s.name, from: s.from, as: agentServerName(s.name), transport: s.config.type, target: s.config.type === "stdio" ? s.config.command : s.config.url }))
    .filter((s) => !have.has(s.as));
  // A remote server whose sign-in only takes pre-registered apps (claude.ai): the other agent can't sign in.
  const withSignIn = await Promise.all(fromClaude.map(async (s) => ({ ...s, signIn: s.transport === "stdio" || !s.target ? "yes" : await signInSupport(s.target) })));
  return { agent, servers, fromClaude: withSignIn };
}

/** The Knowledge setup panel: the catalog, what the team picked, its stores, and whether this dashboard can change it. */
function knowledgeSetup() {
  return {
    catalog: KNOWLEDGE_TOOLS, chosen: chosenTools(),
    stores: docSources().sources.filter((s) => s.kind === "store").map((s) => s.key),
    canEdit: !HOSTED,
  };
}

/**
 * What a run that should use these sources gets (unknown ones are refused): external
 * providers add a note on reaching them through their connector; knowledge stores add
 * their local copy as a folder to read, and a note on what's in it.
 */
function docsRunNote(keys: unknown, page: unknown): { keys: string[]; note: string | null; addDirs: string[] } {
  const list = Array.isArray(keys) ? [...new Set(keys.map(String))].slice(0, 5) : [];
  const stores = list.filter((k) => knowledge.source(k).kind === "store");
  const notes = list.filter((k) => !stores.includes(k)).map((k) => externalDocs(k).provider.runNote(list.length === 1 && page ? String(page) : null));
  const access = knowledge.runAccess(stores);
  if (access.note) notes.push(access.note);
  return { keys: list, note: notes.length ? notes.join("\n\n") : null, addDirs: access.addDirs };
}
const memory = new Memory(MAIN_WORKSPACE_PATH);
const knowledge = new Knowledge(MAIN_WORKSPACE_PATH, LEDGER_DIR);
const people = new People(MAIN_WORKSPACE_PATH, { version: VERSION });
const connections = new Connections(MAIN_WORKSPACE_PATH);
const models = new Models({ root: MAIN_WORKSPACE_PATH, ledgerDir: LEDGER_DIR, hosted: !!HOSTED });
models.onChange = () => live.refresh("models");
const mcpLogin = new McpLogin(MAIN_WORKSPACE_PATH);
const explore = new Explore(MAIN_WORKSPACE_PATH);
const search = new Search({
  root: MAIN_WORKSPACE_PATH,
  memory,
  issues: () => { const t = trackers.get(); return (t.cache && t.cache.issues) || []; },
  issueLabel: () => trackers.config().label,
  runs: () => runs.list(),
});
const launcher = new AppLauncher({
  logDir: path.join(LEDGER_DIR, "apps"),
  portOf,
  isUp: checkPort,
  mainWs: { slug: "main", name: "Main Workspace", path: MAIN_WORKSPACE_PATH },
  resolvePort: async (ws, key, starting) => (await resolvePort(ws, key, starting)).port,
  ensurePorts,
});
launcher.onChange = () => { live.refresh("jobs"); live.refresh("status"); };
// The Get started page: each step's state from the check the dashboard already has for it.
const onboarding = new Onboarding({
  root: MAIN_WORKSPACE_PATH, ledgerDir: LEDGER_DIR, hosted: !!HOSTED, roleLocked: !!ROLE_LOCK,
  probes: {
    claudeAuth: (force) => claudeAuth(force),
    machine: (force) => machine.get(force),
    connections: () => connections.list(),
    atlassian: () => atlassian.get().status(),
    snapshot: () => { try { const s = snapshotSource(); return s ? { label: s.label, connected: s.status().connected } : null; } catch { return null; } },
  },
});

/** /api/apps/jobs and the live `jobs` topic. */
function jobsView() {
  const cfg = appsConfig();
  return { jobs: launcher.list(), stacks: cfg.stacks, groups: cfg.groups, defaultStack: cfg.defaultStack, hasSetup: !!cfg.setup, configured: cfg.configured, error: cfg.error };
}

/** /api/deck and the live `deck` topic. */
function deckView() {
  return {
    ...deck.config(),
    // Team names as issues carry them (the search palette's Implement), and the bot your Implement runs start on.
    issues: { ...issuesConfig().issues, implementBot: implementBotView() },
    stats: runs.stats(),
    // A role's hidden skills are off in Claude too (profile.ts); don't offer them here.
    skills: ((hidden) => deck.skills().filter((s) => !hidden.includes(s.name)))(readProfile(LEDGER_DIR).hiddenSkills),
    workspaces: listWorkspaces().map(({ slug, name, ticketId }) => ({ slug, name, ticketId })),
    options: { models: MODELS, efforts: EFFORTS, permissionModes: PERMISSION_MODES },
  };
}

claudeAuth().catch(() => {}); // sign-in state: runs check it before starting
machine.get().catch(() => {}); // warm caches so the first page load has them
// The boot payload's Get started count, once the sign-in and Machine checks above are cached; no `claude mcp list` at startup.
setTimeout(() => { onboarding.warm().catch(() => {}); }, 5000).unref();
usage.get().catch(() => {});
Promise.resolve().then(() => trackers.get().issues(deck.config().issues)).catch(() => {});

/** A ticket id from a request, normalized, or null if it doesn't look like one of the team's. */
function ticketParam(v: unknown): string | null {
  const raw = String(v || "").trim();
  if (ticketRe().test(raw)) return raw;
  const up = raw.toUpperCase();
  return ticketRe().test(up) ? up : null;
}
const MODEL_RE = /^[a-z][a-z0-9.\-]{1,63}(\[[a-z0-9]+\])?$/;
const MODELS = ["opus", "sonnet", "haiku", "fable"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** Every effort another agent may take (Codex adds "ultra"); the CLI rejects one its model doesn't. */
const AGENT_EFFORTS = [...EFFORTS, "ultra", "none"];
const PERMISSION_MODES = ["auto", "acceptEdits", "dontAsk", "plan"];
const TRIGGERS = new Set(["manual", "ask", "explain", "search", "issues", "make-changes", "meetings", "memory", "bot"]);
const MAX_RUN_BUDGET_USD = 100;
// A run whose preset sets no cap gets this one while runBudget is on.
const DEFAULT_RUN_BUDGET_USD = 5;
const SESSIONS_TTL_MS = 5000;

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The agents' last status (installed, signed in, models), refreshed in the background. */
let agentsCache: { at: number; list: AgentStatus[] } | null = null;
function agentsNow(force = false): Promise<AgentStatus[]> {
  // Local and team models are Claude's too: what's downloaded now decides which it lists.
  return models.refresh().catch(() => {}).then(() => agentStatuses(force)).then((list) => { agentsCache = { at: Date.now(), list }; return list; });
}
agentsNow().catch(() => {});

/** Shared guard for manual and scheduled launches (and replies). Returns an error string or null. */
function launchBlocker(agentId: unknown = "claude", model?: string | null): string | null {
  const agent = agentOf(agentId);
  if (agent.id === "claude" && isRoutedId(model)) {
    // A local or team model: Claude Code has to be here, but not signed in, and Claude's
    // usage meters and dollar budgets don't apply (it isn't Claude's usage).
    if (!routeOf(model)) return `${model.replace(/^(local|team)\//, "")} isn't available. Open the Models page to download it or check its endpoint.`;
    const auth = claudeAuthCached();
    if (auth && !auth.installed) return "Claude Code isn't installed on this machine. Open the Machine page to install it.";
    const { limits } = deck.config();
    if (runs.runningCount() >= limits.maxConcurrentRuns) return `Already ${runs.runningCount()} runs in flight (limit ${limits.maxConcurrentRuns}).`;
    return null;
  }
  if (agent.id !== "claude") {
    // Another agent: its last known status (installed, signed in); the dashboard's own limits still apply.
    if (!agentsCache || Date.now() - agentsCache.at > 60_000) agentsNow().catch(() => {});
    const st = agentsCache?.list.find((a) => a.id === agent.id);
    if (st && st.problem) return st.problem;
    const { limits } = deck.config();
    if (runs.runningCount() >= limits.maxConcurrentRuns) return `Already ${runs.runningCount()} runs in flight (limit ${limits.maxConcurrentRuns}).`;
    return null;
  }
  // Claude Code itself: a clear message now beats a run that fails on its first turn.
  const auth = claudeAuthCached();
  if (!auth || Date.now() - auth.checkedAt > 60000) claudeAuth().catch(() => {}); // refresh for next time
  if (auth && !auth.installed) return "Claude Code isn't installed on this machine. Open the Machine page to install it.";
  if (auth && !auth.loggedIn) {
    return HOSTED
      ? "You aren't signed in to Claude yet. Open the Machine page and click Sign in to Claude, then try again."
      : "Claude Code isn't signed in. Open the Machine page and click Sign in (it opens a terminal for the browser sign-in), then try again.";
  }
  const { limits } = deck.config();
  if (runs.runningCount() >= limits.maxConcurrentRuns) {
    return `Already ${runs.runningCount()} runs in flight (limit ${limits.maxConcurrentRuns}).`;
  }
  // Subscription limits, from the last /usage read (at most a couple of minutes old).
  const report = usage.peek();
  for (const m of (report && report.meters) || []) {
    const cap = m.kind === "session" ? limits.pauseAtSessionPct : m.kind === "week" ? limits.pauseAtWeeklyPct : null;
    if (cap != null && m.pct >= cap) return `${m.label} is at ${m.pct}% (runs pause at ${cap}%)${m.resets ? `; resets ${m.resets}` : ""}.`;
  }
  if (limits.dailyBudgetUsd) {
    const spent = runs.spentSince(startOfToday());
    if (spent >= limits.dailyBudgetUsd) return `Daily budget reached: $${spent.toFixed(2)} of $${limits.dailyBudgetUsd}.`;
  }
  return null;
}

// ------------------------------------------------------------------ run actions
// What a run's POST routes do (reply, the queue, plan mode, cancel), shared by those routes and the
// commands Remote control brings from the hosted dashboard (remoteExecutor), so both go through the
// same limits. Each throws httpError with a user-facing message.

/** POST /api/runs/:id/reply: a new turn. { model } moves the rest of the run on to another model. */
function replyToRun(id: string, body: Record<string, any>): RunMeta {
  const run = runs.get(id);
  // { model }: the rest of the run on another model (Claude runs: e.g. from a local model on to Opus).
  const switchTo = body.model !== undefined && body.model !== run?.model ? String(body.model || "") : undefined;
  if (switchTo !== undefined) {
    if (agentOf(run?.agent).id !== "claude") throw httpError(400, "Only Claude runs can change model.");
    if (!(isRoutedId(switchTo) ? routeOf(switchTo) : MODEL_RE.test(switchTo))) throw httpError(400, `Unknown model ${switchTo}`);
  }
  const model = switchTo ?? run?.model;
  const blocker = launchBlocker(run?.agent, model);
  if (blocker) throw httpError(429, blocker);
  const ids = attachments.check(body.attachments);
  // The cap follows the current setting: off drops it, even for a run started with one; none on a local or team model.
  // A run started on one has no cap stored, so moving it on to Claude gets the default cap a new run would.
  const budgetUsd = !deck.config().limits.runBudget || isRoutedId(model) ? null : run?.budgetUsd ? undefined : DEFAULT_RUN_BUDGET_USD;
  // On to a Claude model: the effort asked for, else the deck's default (an open model takes none).
  const effort = switchTo === undefined ? undefined : isRoutedId(switchTo) ? null : (EFFORTS.includes(body.effort) ? body.effort : deck.config().defaults.effort) || null;
  return runs.reply(id, body.text, { budgetUsd, attachments: ids, automatic: body.automatic === true, ...(switchTo !== undefined ? { model: switchTo, effort } : {}) });
}

const QUEUE_ACTIONS = new Set<string>(["queue", "queue-auto", "queue-edit", "queue-remove", "queue-send"]);

/** POST /api/runs/:id/<action>: queued messages, typed while Claude works and sent when the turn ends (shared/api.ts RunMeta.queued). */
function queueAction(id: string, action: QueueAction, body: Record<string, any>): RunMeta {
  switch (action) {
    case "queue": return runs.enqueue(id, body.text, typeof body.autoSend === "boolean" ? body.autoSend : undefined);
    case "queue-auto": return runs.setQueueAutoSend(id, !!body.on);
    case "queue-edit": return runs.editQueued(id, String(body.id || ""), body.text);
    case "queue-remove": return runs.removeQueued(id, String(body.id || ""));
    case "queue-send": {
      const blocker = launchBlocker(runs.get(id)?.agent, runs.get(id)?.model);
      if (blocker) throw httpError(429, blocker);
      return runs.sendQueued(id, { budgetUsd: deck.config().limits.runBudget ? undefined : null });
    }
  }
}

/** POST /api/runs/:id/plan-mode. */
function setRunPlanMode(id: string, on: boolean): RunMeta {
  return runs.setPlanMode(id, on);
}

/**
 * POST /api/runs/delete { ids } and /api/runs/delete-older { days, dryRun? }: runs gone for good.
 * A deleted terminal session isn't taken over again by auto-adopt (remembered in ADOPT_DELETED).
 * The ids come from the request (capped there) or from the age cleanup's own selection.
 */
function deleteRuns(ids: string[]): DeleteRunsResponse {
  const { deleted, skipped } = runs.delete(ids);
  const sessions = deleted.filter((r) => r.adoptedFrom && r.sessionId).map((r) => r.sessionId!);
  for (const id of sessions) adoptRefused.add(id);
  rememberDeletedSessions(sessions);
  remoteLink?.noteDeleted(deleted.map((r) => r.id));
  if (deleted.length) { usage.invalidate(); live.refresh("runs"); live.refresh("overview"); live.refresh("routines"); }
  return { count: deleted.length, deleted: deleted.length, skipped };
}

/** POST /api/runs/:id/cancel: stop the turn, or dismiss a waiting question. */
function cancelRun(id: string): void {
  if (!runs.cancel(id)) throw httpError(409, "Nothing to cancel: the run isn't working or waiting.");
}

/** Validate a launch request and start the run. Throws with a user-facing message. */
/** `addDirs`: more folders the run may read and write (the dashboard's own launches, never a request's). */
/** `tagBotId`: show the run in this bot's channel, and nothing more (its settings, instructions and memory don't apply). */
function launchRun(body: LaunchRequest, trigger: string, extra: { addDirs?: string[]; tagBotId?: string } = {}): RunMeta {
  // The implement preset only ever takes a bot as a tag (bots.ts launchBotPlan); anything else runs as it.
  const plan = launchBotPlan(body.presetId, deck.config().issues.implementPreset, body.botId, trigger);
  // As a bot: its settings fill in what the launch leaves out (a routine's own model or effort still wins).
  const found = plan.bot ? bots.get(plan.bot) : null;
  if (plan.bot && !found) throw httpError(400, `Unknown bot ${plan.bot}`);
  if (found?.problem) throw httpError(400, `The bot ${found.bot.name} can't run: ${found.problem}`);
  const bot = found?.bot || null;
  // An Implement launch's tag names a bot this dashboard must have, as a full bot would (nothing is remembered).
  if (plan.tag && !bots.get(plan.tag)) throw httpError(400, `Unknown bot ${plan.tag}`);
  // Factory intake's tag: a bot missing here (another person's, or removed) leaves the run untagged.
  // `bot` stays null for a tag, so none of the bot's settings, prompt or memory below apply.
  const tag = bot ? { botId: undefined, warning: null }
    : plan.tag ? { botId: plan.tag, warning: null }
    : botTag(extra.tagBotId, (id) => !!bots.get(id));
  if (tag.warning) console.warn(tag.warning);
  const tagId = tag.botId;
  if (bot) {
    const given = (v: unknown) => v !== undefined && v !== null && v !== "";
    const fill: Partial<LaunchRequest> = { agent: bot.agent, model: bot.model, effort: bot.effort, workspace: bot.workspace, permissionMode: bot.permissionMode };
    body = { ...body };
    for (const [k, v] of Object.entries(fill)) if (!given((body as any)[k]) && given(v)) (body as any)[k] = v;
    if (body.planMode === undefined && bot.planMode) body.planMode = true;
  }
  const presetAgent = body.presetId ? (deck.preset(body.presetId) as any)?.agent : undefined;
  const agentId = body.agent ?? presetAgent ?? deck.config().defaults.agent ?? "claude";
  if (!isAgentId(agentId)) throw httpError(400, `Unknown agent ${agentId}`);

  const preset = body.presetId ? deck.preset(body.presetId) : null;
  if (body.presetId && !preset) throw httpError(400, `Unknown preset ${body.presetId}`);
  const prompt = preset ? deck.renderPrompt(preset, body.args || {}, body.options || {}) : String(body.prompt || "").trim();
  if (!prompt) throw httpError(400, "Prompt is empty.");

  const pick = (key: string) => ((body as any)[key] !== undefined && (body as any)[key] !== "" ? (body as any)[key] : preset ? preset[key] : undefined);
  // Nothing chosen (Explain, routines, Implement from Issues…): the deck's default model/effort.
  const { defaults, limits } = deck.config();
  // The deck's default model and effort are Claude's; another agent uses its own default unless one is picked.
  // A Claude alias (opus, sonnet…) means nothing to another agent: it uses its own default instead.
  const picked = pick("model");
  const model = (agentId !== "claude" && (MODELS.includes(picked) || isRoutedId(picked)) ? null : picked) || (agentId === "claude" ? defaults.model : null);
  // A local or team model takes no effort (and no dollar budget: it isn't Claude's usage).
  const routed = isRoutedId(model);
  const effort = routed ? null : pick("effort") || (agentId === "claude" ? defaults.effort : null);
  const blocker = launchBlocker(agentId, model) || factoryBlocker(prompt);
  if (blocker) throw httpError(429, blocker);
  const permissionMode = pick("permissionMode") || "auto";
  // No per-run cap unless the runBudget setting is on (on a subscription it only stops working runs).
  const budgetUsd = limits.runBudget && !routed ? Number(pick("budgetUsd")) || DEFAULT_RUN_BUDGET_USD : null;
  // A model becomes a CLI argument: aliases or full ids only (e.g. rejects "--bare"); a routed one must be known (above).
  if (model && !routed && !MODEL_RE.test(model)) throw httpError(400, `Invalid model ${model}`);
  if (effort && !(agentId === "claude" ? EFFORTS : AGENT_EFFORTS).includes(effort)) throw httpError(400, `Unknown effort ${effort}`);
  if (!PERMISSION_MODES.includes(permissionMode)) throw httpError(400, `Unsupported permission mode ${permissionMode}`);
  if (budgetUsd !== null && (budgetUsd <= 0 || budgetUsd > MAX_RUN_BUDGET_USD)) throw httpError(400, `Budget must be between $0 and $${MAX_RUN_BUDGET_USD}.`);
  const attachmentIds = attachments.check(body.attachments);

  const ws = workspaceBySlug(body.workspace || (preset && preset.workspace) || "main");
  if (!ws) throw httpError(400, `Unknown workspace ${body.workspace}`);
  const args = body.args || {};
  const argText = Object.values(args).filter(Boolean).join(" ");
  const docs = docsRunNote(body.docSources, body.docPage);
  // A bot's memory folder is in the ledger, outside a worktree's folder: the run may write there.
  const botDir = bot ? path.dirname(bots.memoryFile(bot.id)) : null;
  if (botDir) fs.mkdirSync(botDir, { recursive: true });
  // Nobody answers it: asked for on the launch, or an `auto` option is on (Implement's --auto, the Factory's autonomous mode).
  const autoOption = (preset?.options || []).find((o: any) => o.name === "auto");
  const autoAsked = body.options?.auto;
  const autonomous = body.autonomous === true || autoAsked === true || (autoAsked === undefined && !!autoOption?.default);

  const meta = runs.start({
    docSources: docs.keys,
    extraPrompt: [
      bot ? botPrompt(bot, bots.memoryFile(bot.id)) : null,
      // Build with Claude: it works the bot out with you and ends with a <<BOT>> block (not as a bot itself).
      !bot && body.botBuilder === true ? builderPrompt({ workspaces: listWorkspaces().map((w) => w.slug) }) : null,
      docs.note,
    ].filter(Boolean).join("\n\n") || null,
    // A memory fix edits Claude's memory folder, outside the workspace: any agent's sandbox may write there.
    addDirs: [...(body.trigger === "memory" ? [...docs.addDirs, memory.dir] : docs.addDirs), ...(botDir ? [botDir] : []), ...(extra.addDirs || [])],
    presetId: preset ? preset.id : null,
    label: runLabel(preset ? `${preset.label}${argText ? ` · ${argText}` : ""}` : body.label, prompt),
    prompt,
    cwd: ws.path,
    workspace: ws.slug,
    model,
    effort,
    permissionMode: permissionMode === "plan" ? "auto" : permissionMode,
    planMode: !!body.planMode || permissionMode === "plan",
    budgetUsd,
    trigger: body.trigger && TRIGGERS.has(body.trigger) ? body.trigger : trigger,
    // Only a meeting's own Ask launch says which meeting; a run started elsewhere can't record tickets against one.
    meetingId: trigger === "meetings" && typeof body.meetingId === "string" && MEETING_ID_RE.test(body.meetingId) ? body.meetingId : undefined,
    attachments: attachmentIds,
    agent: agentId,
    autonomous,
    botId: bot?.id ?? tagId,
    botTagOnly: !bot && !!tagId,
    // Started by a schedule or a bot's Jira trigger, not a person: a <<ROUTINE>> block is only proposed.
    automatic: trigger.startsWith("routine:") || trigger.startsWith("jira:"),
  });
  // A person's Implement from the dialog: its bot (or none) is what the dialog offers next time.
  if (plan.remember) rememberImplementBot(tagId ?? "");
  return meta;
}

/**
 * Saves the bot your next Implement starts on (deck.ts issues.implementBot; "" = no bot). A launch on
 * what the dialog offered anyway saves nothing, so an untouched default never becomes your choice and
 * a later change to factory.json intake.bot still reaches you. A failed save never fails the launch.
 */
function rememberImplementBot(id: string): void {
  if ((id || null) === implementBotView()) return;
  try {
    deck.savePersonal({ issues: { implementBot: id } }, { models: (m) => MODEL_RE.test(m) || isRoutedId(m), efforts: EFFORTS });
    live.refresh("deck");
  } catch (e) {
    console.warn(`Couldn't save your Implement bot: ${(e as Error).message}`);
  }
}

/** The bot the launch dialog starts an Implement run on (DeckResponse.issues.implementBot): bots.ts effectiveImplementBot. */
function implementBotView(): string | null {
  const usable = (id: string) => { const b = bots.get(id); return !!b && !b.problem; };
  let intakeBot: string | null = null;
  try { intakeBot = factoryConfigState(true).config.intake.bot; } catch { /* no factory.json: no intake bot */ }
  return effectiveImplementBot(deck.personal().issues.implementBot, intakeBot, usable);
}

function settingsView() {
  const team = deck.teamConfig();
  const mine = deck.personal();
  const eff = deck.config();
  return {
    team: { limits: team.limits, defaults: team.defaults },
    mine,
    effective: { limits: eff.limits, defaults: eff.defaults },
    options: { models: MODELS, efforts: EFFORTS },
    attachments: attachments.usage(),
  };
}

/** A raw request body (an upload), up to `max` bytes; past that a 413 with `tooLarge` (by default, about files). */
function readRawBody(req: http.IncomingMessage, max: number, tooLarge = `Files can be up to ${Math.round(max / 1024 / 1024)} MB.`): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on("data", (d: Buffer) => {
      n += d.length;
      if (n > max) { reject(httpError(413, tooLarge)); req.destroy(); return; }
      chunks.push(d);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// Bots (bots.ts): the team's from .claude/dashboard/bots (through a PR), yours and every bot's memory in the ledger.
const bots = new Bots({ teamDir: path.join(MAIN_WORKSPACE_PATH, ".claude", "dashboard", "bots"), personalDir: path.join(LEDGER_DIR, "bots") });

/** A bot's turn that a person started proposed a routine: create it as one of the bot's schedules (bots.ts autoCreatesRoutine). */
function autoCreateBotRoutine(meta: RunMeta) {
  if (!autoCreatesRoutine(meta)) return;
  try {
    const routine = routines.save({ ...meta.routineProposal!.routine, bot: meta.botId, id: undefined });
    runs.markRoutineCreated(meta.id, routine.id, { auto: true });
    routinesChanged();
  } catch { /* stays a proposal: Create on the run page says what's wrong */ }
}

function botsView(): BotsResponse {
  const resolved = new Map(bots.list().map((b) => [b.bot.id, b]));
  return { bots: bots.view().map((v) => ({ ...v, jiraWatch: jiraTriggers.view(resolved.get(v.id)!) })) };
}
/** After a bot changed: every open page, now. */
function botsChanged(): BotsResponse {
  const v = botsView();
  live.publish("bots", v);
  return v;
}

// Routines (routines.ts): team ones from deck.json, your own from the ledger, started on their schedule.
const routines = new Routines(path.join(LEDGER_DIR, "routines.json"), () => {
  const { routines: list, presets } = deck.config();
  return { routines: list, presets };
}, HOSTED ? null : (id, entry) => deck.saveTeamRoutine(id, entry));
routines.botExists = (id) => !!bots.get(id);

/** A routine's prompt: its preset filled in, or its own prompt. */
function routinePrompt(r: Routine): string {
  if (!r.preset) return r.prompt || "";
  const preset = deck.preset(r.preset);
  if (!preset) throw httpError(400, `Unknown preset ${r.preset}`);
  return deck.renderPrompt(preset, r.args || {});
}

/** Fire a routine: a new run, or with mode "continue" a reply to its last run when that can take one. */
function fireRoutine(r: Routine, lastRunId: string | null): FireOutcome {
  if (r.mode === "continue" && lastRunId) {
    const last = runs.get(lastRunId);
    // Only a run of the same bot (or of none): after the routine's bot changed, a new run starts as the new one.
    if (last && REPLYABLE.has(last.status) && !last.remote && !last.handoffPendingAt && (last.botId || "") === (r.bot || "")) {
      const text = `[Dashboard routine] ${r.label || r.id}: the next scheduled run (${describeSchedule(r)}).\n\n${routinePrompt(r)}`;
      return { ok: true, runId: replyToRun(lastRunId, { text, automatic: true }).id };
    }
  }
  const run = launchRun({
    presetId: r.preset, args: r.args, prompt: r.preset ? undefined : r.prompt, label: r.label,
    workspace: r.workspace, model: r.model, effort: r.effort, permissionMode: r.permissionMode, botId: r.bot,
  }, `routine:${r.id}`);
  return { ok: true, runId: run.id };
}

const scheduler = new Scheduler(routines, path.join(LEDGER_DIR, "scheduler-state.json"), {
  fire: fireRoutine,
  busy: (runId) => {
    const m = runs.get(runId);
    if (!m) return null;
    if (runs.live.has(runId) || m.status === "running") return "still working";
    if (m.status === "waiting") return "waiting on your answer";
    return null;
  },
});
scheduler.start();

/**
 * GET /api/routines, and what the routine routes return: the routines, and every run with a
 * watch on however old it is (the runs topic carries only the newest 200).
 */
function routinesView(): RoutinesResponse {
  return { routines: scheduler.view(), loops: runs.list().filter(watchActive), teamEditable: !HOSTED && !isReader() };
}
/** After a routine changed: every open page, now. */
function routinesChanged(): RoutinesResponse {
  const v = routinesView();
  live.publish("routines", v);
  return v;
}

// Local dictation (whisper.ts): whisper-server on 127.0.0.1, started on the first transcription.
const whisper = new Whisper();
// The model that suits this machine, unless the other one is the one already downloaded.
void hardware(MAIN_WORKSPACE_PATH).then((hw) => {
  const picked = pickModel(hw);
  const other = (Object.keys(WHISPER_MODELS) as (keyof typeof WHISPER_MODELS)[]).find((m) => m !== picked)!;
  whisper.model = !whisper.modelReady(picked) && whisper.modelReady(other) ? other : picked;
}).catch(() => {});
function dictationView() {
  return { available: !HOSTED, ...whisper.status() };
}

// Bots' Jira triggers (bot-triggers.ts): a bot's JQL, checked every few minutes; a new or changed issue starts a run of it.
const jiraTriggers = new JiraTriggers(path.join(LEDGER_DIR, "bot-triggers.json"), {
  bots: () => bots.list(),
  search: (jql, limit) => {
    const tracker = trackers.config().kind === "jira" ? trackers.get() : null;
    if (!tracker?.search) return Promise.reject(new Error("Jira isn't this workspace's issue tracker (workspace.json issues.kind)."));
    return tracker.search(jql, limit);
  },
  fire: (bot, prompt) => {
    const sel = prompt.split("\n")[0];
    return launchRun({ prompt, botId: bot.id, label: `${bot.name}: ${sel.replace(/^\[Jira trigger\] Your Jira search found /, "").replace(/\.$/, "")}` }, `jira:${bot.id}`).id;
  },
  busy: (runId) => {
    const m = runs.get(runId);
    if (!m) return null;
    if (runs.live.has(runId) || m.status === "running") return "still working";
    if (m.status === "waiting") return "waiting on your answer";
    return null;
  },
});
jiraTriggers.start();

// Watches (<<WATCH>> blocks: PRs, intervals, checks): a wake-up is a reply to the run, under the same limits as yours.
const watcher = new Watcher(runs, {
  allowCommand: (command) => commandAllowed(command, deck.config().loops?.allowCommands),
  wake: (id, text) => {
    const blocker = launchBlocker(runs.get(id)?.agent, runs.get(id)?.model);
    if (blocker) return blocker;
    try {
      runs.reply(id, text, { budgetUsd: deck.config().limits.runBudget ? undefined : null, automatic: true });
      return null;
    } catch (e) {
      return e.message;
    }
  },
});
watcher.start();

// /api/events: the shared data each page used to poll. Cadences are the old poll
// intervals; runs and jobs also refresh the moment they change (hooks above).
live.register("jobs", jobsView, 10000);
live.register("runs", () => ({ runs: runs.list().slice(0, 200), stats: runs.stats(), ...remoteRuns(200) }), 15000);
live.register("overview", getOverview, 5000);
live.register("status", sharedStatus, 5000);
live.register("deck", deckView, 30000);
live.register("routines", routinesView, 30000);
live.register("bots", botsView, 60000);
live.register("inbox", () => inbox.get(false), 60000);
live.register("models", () => models.view(), 30000);
live.register("factory", factoryBoard, 5000);
// Get started's count and steps after a sign-in, clone or role change elsewhere (onboarding.refresh()), for every open page.
onboarding.onChange = (r) => live.publish("onboarding", r);
// Hosted: each linked computer's online state (RemoteLinkLive[]). Refreshed by every sync, open and
// revoke; the cadence catches a link going quiet (offline after ONLINE_MS with nothing to refresh it).
if (mirror) live.register("remote-links", () => mirror.remoteLinks(), 15000);

let sessionsCache = { at: 0, data: [] as any[] };
function listSessions(): Promise<any[]> {
  if (Date.now() - sessionsCache.at < SESSIONS_TTL_MS) return Promise.resolve(sessionsCache.data);
  return new Promise((resolve) => {
    execFile("claude", ["agents", "--json"], { timeout: 10000, windowsHide: true, env: claudeEnv() }, (err, stdout) => {
      let data: any[] = [];
      try { data = JSON.parse(stdout || "[]"); } catch {}
      if (err && !data.length) data = sessionsCache.data;
      sessionsCache = { at: Date.now(), data };
      resolve(data);
    });
  });
}

async function getOverview() {
  const all = runs.list();
  const today = startOfToday();
  const weekAgo = Date.now() - 7 * 86400000;
  const week = all.filter((r) => Date.parse(r.startedAt) >= weekAgo && r.status !== "running");
  const { limits } = deck.config();
  const runBySession = new Map(all.map((r) => [r.sessionId, r.id]));
  const [rawSessions, usageReport] = await Promise.all([listSessions(), usage.get().catch(() => null)]);
  return {
    stats: {
      runsToday: all.filter((r) => Date.parse(r.startedAt) >= today).length,
      running: runs.runningCount(),
      waiting: all.filter((r) => r.status === "waiting").length,
      maxConcurrentRuns: limits.maxConcurrentRuns,
      pauseAtSessionPct: limits.pauseAtSessionPct,
      pauseAtWeeklyPct: limits.pauseAtWeeklyPct,
      weekRuns: week.length,
      weekSucceeded: week.filter((r) => r.status === "succeeded").length,
    },
    usage: usageReport,
    sessions: rawSessions.map((s) => ({ ...s, runId: runBySession.get(s.sessionId) || null })),
    routines: scheduler.view(),
    desktopTasks: deck.desktopTasks(),
    timestamp: new Date().toISOString(),
  };
}

/** Dashboard runs per local day for the Usage page: counts by status and by what started them. */
function runsByDay(days: number) {
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));
  const out = new Map<string, { date: string; byStatus: Record<string, number>; byTrigger: Record<string, number>; turns: number }>();
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setDate(d.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.set(key, { date: key, byStatus: {}, byTrigger: {}, turns: 0 });
  }
  for (const r of runs.list()) {
    const t = new Date(r.startedAt);
    const key = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
    const day = out.get(key);
    if (!day) continue;
    day.byStatus[r.status] = (day.byStatus[r.status] || 0) + 1;
    const trig = r.trigger.startsWith("routine:") ? "routine" : r.presetId ? "preset" : r.trigger;
    day.byTrigger[trig] = (day.byTrigger[trig] || 0) + 1;
    day.turns += r.turns || 1;
  }
  return [...out.values()];
}

/**
 * deck.json issues with teams and implementTeams as issues name them (a GitHub repo may be written
 * owner/name, in any case), and the entries that name no team the tracker reads. Those stay as
 * written, so they match nothing rather than reading as "all".
 */
function issuesConfig() {
  const cfg = deck.config().issues;
  const tracker = trackers.get();
  const unknown: { key: string; team: string }[] = [];
  const named = (key: "teams" | "implementTeams") => [...new Set(((cfg[key] || []) as string[]).map((team) => {
    const name = tracker.teamName ? tracker.teamName(team) : team;
    if (name === null) unknown.push({ key, team });
    return name ?? team;
  }))];
  return { issues: { ...cfg, teams: named("teams"), implementTeams: named("implementTeams") }, unknown };
}

/** Issues plus local context: an existing worktree, and any dashboard implement/explain run. */
async function getIssues(force: boolean) {
  const { issues: cfg, unknown } = issuesConfig();
  const tracker = trackers.get();
  const tcfg = trackers.config();
  const reader = isReader();
  // Your own board filter (Settings → issues.query), when the tracker has a query language.
  const queryHelp = tracker.queryHelp();
  const query = queryHelp ? deck.personal().issues.query || "" : "";
  let data;
  try { data = await tracker.issues({ ...cfg, query }, force); }
  catch (e) { data = { connected: true, issues: [], error: `Your filter: ${e.message}` }; }
  const list = data.issues || [];
  const worktrees = new Set(listWorkspaces().map((w) => (w.ticketId || w.name || "").toUpperCase()));
  const lastRuns = new Map<string, any>();
  for (const r of runs.list()) {
    const id = implementTicket(r.prompt);
    if (id && !lastRuns.has(id)) lastRuns.set(id, { id: r.id, status: r.status, startedAt: r.startedAt });
  }
  // No states/teams configured: show whatever the tracker returned, in the order first seen.
  const seen = (key: string) => [...new Set(list.map((i) => i[key]).filter(Boolean))] as string[];
  const implementTeams: string[] = cfg.implementTeams;
  return {
    ...data,
    teamsWarning: unknown.length ? `deck.json ${unknown.map((u) => `issues.${u.key} "${u.team}"`).join(", ")} ${unknown.length === 1 ? "doesn't" : "don't"} name one ${tcfg.label} team this workspace reads, so ${unknown.length === 1 ? "it matches" : "they match"} no issues. Check the spelling${tcfg.kind === "github" ? " (a repo in workspace.json issues.repos, as owner/name or name)" : ""}.` : null,
    tracker: { kind: tcfg.kind, label: tcfg.label, configured: tcfg.configured, supported: tcfg.supported },
    connect: data.connected ? null : tracker.connectHelp(),
    states: cfg.states && cfg.states.length ? cfg.states : seen("state"),
    // An unknown team gets the note above, not a chip that filters to nothing.
    teams: cfg.teams.length ? cfg.teams.filter((t) => !unknown.some((u) => u.key === "teams" && u.team === t)) : seen("team"),
    viewer: tracker.status().viewer,
    keySource: tracker.status().source,
    query: queryHelp ? { value: query, ...queryHelp } : null,
    issues: list.map((i) => ({
      ...i,
      canImplement: !reader && tcfg.implementStates.includes(i.state) && (!implementTeams.length || implementTeams.includes(i.team)),
      hasWorktree: worktrees.has(String(i.id).toUpperCase()),
      lastRun: lastRuns.get(i.id) || null,
    })),
  };
}

function explainPrompt(issue: any) {
  return [
    `Explain issue ${issue.id}: "${issue.title}" (${issue.team}, ${issue.state}${issue.assignee ? `, assigned to ${issue.assignee}` : ""}).`,
    "",
    "Issue description:",
    "---",
    issue.description.trim() || "(no description)",
    "---",
    "",
    "Explain in plain language what it asks for and why, which parts of the codebase it likely touches (look at the code to confirm, and name files), open questions or risks, and a rough size. Don't change anything.",
  ].join("\n");
}

// ------------------------------------------------------------------ server

// The server can start processes with the user's credentials, so a page on
// another origin must not reach it:
//   1. listen on 127.0.0.1 only
//   2. Host must be localhost/127.0.0.1 on our port (defeats DNS rebinding)
//   3. every POST needs the token, sent as a custom header: a cross-origin page
//      can't read it (GET /api/boot is same-origin only) and can't send the header
//      without a CORS preflight we never approve.
// The token persists in the gitignored ledger so open tabs survive a restart.
// Hosted mode swaps 1 and 2 for hosted.ts's checks (the proxy's secret, the public Host
// and Origin, the signed-in owner); the token stays.
function loadDashToken() {
  const file = path.join(LEDGER_DIR, "dashboard-token");
  try {
    const existing = fs.readFileSync(file, "utf-8").trim();
    if (/^[0-9a-f]{48}$/.test(existing)) return existing;
  } catch {}
  const token = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}
const DASH_TOKEN = loadDashToken();
const ALLOWED_HOSTS = new Set([`localhost:${DASHBOARD_PORT}`, `127.0.0.1:${DASHBOARD_PORT}`]);
/** Our own origin, plus the UI dev server (ng serve, workspace.json dashboard.devPort) that proxies to us. */
function originAllowed(origin: string) {
  const ports = [DASHBOARD_PORT, workspaceConfig().dashboard.devPort];
  return ["http://localhost", "http://127.0.0.1"].some((o) => ports.some((port) => origin === `${o}:${port}`));
}

/**
 * Send to hosted (handoff.ts): this computer's dashboard's hosted counterpart, from
 * DASHBOARD_HOSTED_URL or hosting.json `url` ("https://dashboard.example.com"). null when
 * hosted itself, or when neither is set.
 */
function hostedUrl(): string | null {
  if (HOSTED) return null;
  const raw = String(process.env.DASHBOARD_HOSTED_URL || readConfigFile("hosting.json").data?.url || "").trim();
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) ? u.origin : null;
  } catch {
    return null;
  }
}

const handoffs = new HandoffTokens();
// A send that wasn't fetched in time, or never confirmed, unlocks its run again.
setInterval(() => { for (const s of handoffs.expired()) runs.cancelSend(s.runId, s.attempt); }, 30_000).unref();

/**
 * The only routes a page on another site may call: the hosted dashboard's import page
 * fetching a bundle it was given a token for, and confirming the import. Origin must be
 * the hosted dashboard's; the token (single use, minutes long) is the only credential.
 * Chrome asks the person before a public page may reach this computer (Local Network Access).
 */
async function handleHandoffCors(req: http.IncomingMessage, res: http.ServerResponse, url: URL, origin: string) {
  const cors = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Private-Network": "true",
    "Access-Control-Max-Age": "60",
    "Vary": "Origin",
  };
  const fail = (status: number, message: string) => {
    res.writeHead(status, { ...cors, "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: message }));
  };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  const token = url.searchParams.get("t");
  if (req.method === "GET" && url.pathname === "/api/handoff/bundle") {
    const got = handoffs.take(token);
    if (!got) return fail(410, "This link was already used or has expired. Send the run again from your computer.");
    res.writeHead(200, { ...cors, "Content-Type": "application/octet-stream", "Content-Length": got.bundle.length, "Cache-Control": "no-store" });
    return res.end(got.bundle);
  }
  if (req.method === "POST" && url.pathname === "/api/handoff/confirm") {
    let body: any = {};
    try { body = JSON.parse((await readRawBody(req, 64 * 1024)).toString("utf-8") || "{}"); } catch {}
    const sent = handoffs.confirm(token);
    if (!sent) return fail(410, "This send was already confirmed or has expired.");
    // Only a link back to the hosted dashboard itself is kept.
    const link = typeof body.url === "string" && body.url.startsWith(`${origin}/`) ? body.url : null;
    try { runs.finishSend(sent.runId, link, sent.attempt); }
    catch (e) { return fail(e.status || 409, e.message); }
    res.writeHead(200, { ...cors, "Content-Type": "application/json" });
    return res.end(JSON.stringify({ ok: true }));
  }
  return fail(404, "Not found");
}

/** GET /api/boot: the token plus who this workspace is (name, brand, tracker) for the UI. `user`: hosted mode's signed-in email. */
function bootInfo(user: string | null): Boot {
  const ws = workspaceConfig();
  const tracker = trackers.get();
  const tcfg = trackers.config();
  return {
    token: DASH_TOKEN,
    platform: process.platform,
    workspaceRoot: MAIN_WORKSPACE_PATH,
    engineDir: ENGINE_FOLDER,
    version: VERSION,
    startedAt: STARTED_AT,
    port: DASHBOARD_PORT,
    workspace: {
      name: ws.name,
      title: ws.dashboard.title,
      logo: ws.brand.logo ? `/ds/${ws.brand.logo}` : null,
      logoAlt: ws.brand.logoAlt || ws.name,
      favicon: ws.brand.favicon ? `/ds/${ws.brand.favicon}` : null,
      copy: ws.copy,
    },
    issues: {
      kind: tcfg.kind,
      label: tcfg.label,
      configured: tcfg.configured,
      ticketPattern: tcfg.ticketPattern,
      // {id} placeholder; built from the adapter so the UI never hardcodes a tracker's URLs.
      urlTemplate: tracker.issueUrlTemplate?.() ?? null,
    },
    meetings: meetings.boot(),
    profile: (() => {
      const me = readProfile(LEDGER_DIR, ws.roles);
      // ask: the team has roles and this person hasn't picked one yet (the first-start question).
      const hiddenPages = HOSTED ? [...new Set([...me.hiddenPages, ...HOSTED_HIDDEN_PAGES])] : me.hiddenPages;
      return { current: me.profile, role: me.current.id, roleLabel: me.current.label, ask: ws.rolesConfigured && !me.roleChosen && !ROLE_LOCK, roleLocked: !!ROLE_LOCK, hiddenPages };
    })(),
    hosted: HOSTED ? { user } : null,
    hostedUrl: hostedUrl(),
    onboarding: onboarding.boot(),
  };
}

/**
 * /ds/<file>: the team's brand (tokens CSS, logo, favicon) from .claude/dashboard/brand/,
 * falling back to the neutral defaults built into the UI (dist/browser/ds/).
 */
function serveBrand(res: http.ServerResponse, pathname: string): boolean {
  let rel: string;
  try { rel = decodeURIComponent(pathname.slice("/ds/".length)); } catch { return false; }
  if (!rel || rel.includes("..") || rel.includes("\\") || rel.startsWith("/")) return false;
  const full = path.resolve(BRAND_DIR, rel);
  if (!full.startsWith(path.resolve(BRAND_DIR) + path.sep)) return false;
  let st: fs.Stats;
  try { st = fs.statSync(full); } catch { return false; }
  if (!st.isFile()) return false;
  res.writeHead(200, {
    "Content-Type": STATIC_TYPES[path.extname(full).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
  fs.createReadStream(full).pipe(res);
  return true;
}
/** The installable app's manifest (pwa.ts): the team's name, colors and icon. */
function serveManifest(res: http.ServerResponse) {
  const ws = workspaceConfig();
  const manifest = webManifest({ title: ws.dashboard.title, name: ws.name, favicon: ws.brand.favicon, brandDir: BRAND_DIR, defaultsDir: path.join(DIST_DIR, "ds") });
  res.writeHead(200, { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(manifest));
}
const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".map": "application/json",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".ttf": "font/ttf", ".otf": "font/otf",
};

function sendJson(res: http.ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}
function sendError(res: http.ServerResponse, status: number, message: string) {
  sendJson(res, { error: message }, status);
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (d) => {
      body += d;
      if (body.length > 64 * 1024) { reject(httpError(413, "Body too large")); req.destroy(); }
    });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(httpError(400, "Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The built Angular app, read from disk on each request (a rebuild needs no restart). */
function serveApp(res: http.ServerResponse, pathname: string) {
  const index = path.join(DIST_DIR, "index.html");
  if (!fs.existsSync(index)) {
    res.writeHead(503, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(`<!doctype html><title>Dashboard not built</title><body style="font-family:sans-serif;padding:2rem">
      <h1>The dashboard UI isn't built yet</h1><p>Run <code>node ${esc(ENGINE_FOLDER)}/bin/dashboard.mjs restart</code>
      (it builds the UI when needed), or <code>npm ci &amp;&amp; npm run build</code> in <code>${esc(ENGINE_FOLDER)}/</code>.</p>`);
  }
  let rel: string;
  try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400); return res.end(); }
  const full = path.resolve(DIST_DIR, "." + rel);
  const inside = full.startsWith(path.resolve(DIST_DIR) + path.sep);
  if (inside && fs.existsSync(full) && fs.statSync(full).isFile()) {
    const hashed = /-[A-Z0-9]{8,}\.(js|css)$/i.test(full);
    res.writeHead(200, {
      "Content-Type": STATIC_TYPES[path.extname(full).toLowerCase()] || "application/octet-stream",
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
    return fs.createReadStream(full).pipe(res);
  }
  // A path with a file extension that doesn't exist is a 404; anything else is an app route.
  if (path.extname(rel)) { res.writeHead(404); return res.end("Not found"); }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  fs.createReadStream(index).pipe(res);
}

function serveScreenshot(req: http.IncomingMessage, res: http.ServerResponse) {
  const match = req.url!.match(/^\/screenshots\/([^/]+)\/([^/?#]+)/);
  if (!match) { res.writeHead(404); return res.end("Not found"); }
  const slug = decodeURIComponent(match[1]);
  const filename = decodeURIComponent(match[2]);
  if (filename.includes("/") || filename.includes("\\") || filename.includes("..") || filename.startsWith(".")) { res.writeHead(400); return res.end("Bad request"); }
  const ws = workspaceBySlug(slug);
  if (!ws) { res.writeHead(404); return res.end("Unknown workspace"); }
  const contentType = IMAGE_CONTENT_TYPES[path.extname(filename).toLowerCase()];
  if (!contentType) { res.writeHead(415); return res.end("Unsupported media type"); }
  const base = path.resolve(ws.path, screenshotsSubdir());
  const full = path.resolve(base, filename);
  if (!full.startsWith(base + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.stat(full, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": contentType, "Content-Length": stat.size, "Cache-Control": "no-cache" });
    fs.createReadStream(full).pipe(res);
  });
}

async function openTerminalForRun(run: RunMeta) {
  const agent = agentOf(run.agent);
  const command = agent.resumeCommand(run.sessionId, run.model);
  const r = await openTerminal(command, run.cwd, `${agent.label} · ${run.label}`.slice(0, 60), "Session ended. You can close this window.");
  return { opened: r.opened, command: `cd "${run.cwd}"; ${command}` };
}

const RUN_ROUTE = /^\/api\/runs\/([a-z0-9-]+)(?:\/(stream|cancel|verdict|flag|terminal|continuation|reply|plan-mode|changes|diff|rename|watch-stop|watch-approve|queue|queue-edit|queue-remove|queue-send|queue-auto|send-to-hosted|send-cancel|md-file))?$/i;
const RUN_FILE_ROUTE = /^\/api\/runs\/([a-z0-9-]+)\/files\/([^/]+)$/i;
const RUN_OUTPUT_ROUTE = /^\/api\/runs\/([a-z0-9-]+)\/outputs\/(.+)$/i;
const RUN_CHANGE_MAP_ROUTE = /^\/api\/runs\/([a-z0-9-]+)\/change-map\/(.+)$/i;

/** One of a run's attached files: images and PDFs inline, anything else as a download. */
function serveRunFile(res: http.ServerResponse, runId: string, file: string) {
  const full = attachments.file(runId, file);
  if (!full) return sendError(res, 404, "That file is gone (attachments are deleted a while after a run is done).");
  const type = contentTypeOf(full);
  const inline = type.startsWith("image/") || type === "application/pdf" || type.startsWith("text/");
  const name = file.replace(/^[a-f0-9]{12}-/, "");
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": fs.statSync(full).size,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    // Text is shown as text; nothing uploaded is ever rendered as a page.
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${name.replace(/"/g, "")}"`,
  });
  fs.createReadStream(full).pipe(res);
}

/** A file the run made, from its outputs folder (`rel` may name a subfolder): PDFs and images inline, the rest downloads. */
function serveRunOutput(res: http.ServerResponse, runId: string, rel: string) {
  const full = attachments.output(runId, rel);
  if (!full) return sendError(res, 404, "That file is gone (a run's files are deleted a while after it's done).");
  res.writeHead(200, outputHeaders(full, fs.statSync(full).size));
  fs.createReadStream(full).pipe(res);
}

/** A change map from the run's outputs folder, as a sandboxed page for the run page's Map tab (changeMapHeaders). */
function serveRunChangeMap(res: http.ServerResponse, runId: string, rel: string) {
  if (!CHANGE_MAP_RE.test(rel)) return sendError(res, 404, "Not a change map");
  const full = attachments.output(runId, rel);
  const gone = () => sendError(res, 404, "That change map is gone (a run's files are deleted a while after it's done).");
  if (!full) return gone();
  let size: number;
  try { size = fs.statSync(full).size; } catch { return gone(); } // deleted or rewritten since output() looked
  res.writeHead(200, changeMapHeaders(size));
  fs.createReadStream(full).pipe(res);
}

/**
 * GET /api/explore/raw/<path>: a workspace file's bytes, for Explore's previews.
 * `sandbox` gives a previewed page an opaque origin even if opened directly, so
 * its requests carry Origin: null and can't reach the rest of the API.
 */
function serveExploreRaw(res: http.ServerResponse, pathname: string) {
  let rel: string;
  try { rel = decodeURIComponent(pathname.slice("/api/explore/raw/".length)); } catch { return sendError(res, 400, "Bad path"); }
  const full = resolveSafe(MAIN_WORKSPACE_PATH, rel);
  const st = fs.statSync(full);
  if (!st.isFile()) return sendError(res, 404, "Not a file");
  res.writeHead(200, {
    "Content-Type": rawType(full),
    "Content-Length": st.size,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups",
  });
  fs.createReadStream(full).pipe(res);
}

/**
 * Hosted: the newest `limit` mirrored runs for RunsResponse.remote, less any id this pod has (a
 * pod-local run wins). Their `remote` leaves out `online` and `lastSeenAt`, which change on every
 * heartbeat: those are per link (RunsResponse.remoteLinks, the `remote-links` topic).
 */
function remoteRuns(limit: number): { remote?: RunMeta[] } {
  if (!mirror) return {};
  const remote = mirror.list().filter((r) => !runs.get(r.id)).slice(0, limit).map((r) => {
    const { online: _o, lastSeenAt: _s, ...rest } = r.remote!;
    return { ...r, remote: rest };
  });
  return { remote };
}

/** Hosted: the mirrored run with this id, when no pod-local run has it. */
function mirroredRun(id: string): RunMeta | null {
  return mirror && !runs.get(id) ? mirror.get(id) : null;
}

/**
 * /api/remote/*: the person's own computer, linked with a token from Settings (link-tokens.ts).
 * Hosted only. The router sent it here on the token's email; the token must be one of this
 * dashboard's and its owner's, or nothing is served. No dashboard token (x-dash-token): that's
 * the browser's, and this caller has none.
 */
async function handleRemote(req: http.IncomingMessage, res: http.ServerResponse, p: string, user: string | null) {
  if (!HOSTED) return sendError(res, 404, "Not found");
  const link = linkTokens.verify(linkTokenOf(req.url, req.headers), HOSTED.owner || user);
  if (!link) return sendError(res, 401, "This computer's link token isn't valid here (it was removed, or is for someone else's dashboard). Make a new one in your hosted dashboard's Settings.");
  if (req.method === "GET" && p === "/api/remote/hello") {
    return sendJson(res, { ok: true, owner: HOSTED.owner || user, link, version: VERSION, protocol: REMOTE_PROTOCOL });
  }
  // Everything below is keyed on the verified `link`, never on what the computer says it is.
  if (req.method === "GET" && p === "/api/remote/link") {
    // Which computer it is (shared/remote.ts MACHINE_ID_RE, else ignored): only decides a takeover.
    const asked = new URL(req.url || "", "http://x").searchParams.get("machine");
    const machine = asked && MACHINE_ID_RE.test(asked) ? asked : null;
    // A refusal (401/409) is a plain error, before any header; then headers and openLink, no await between.
    mirror!.assertCanOpen(link, machine);
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    mirror!.openLink(link, res, machine); // pings, and lets go of the stream on close, itself
    return;
  }
  if (req.method === "POST" && p === "/api/remote/sync") {
    // Its own reader: a sync can be far bigger than readJsonBody's 64 KB (413 past SYNC_MAX_BYTES).
    // A declared oversize body gets a real 413, unread. One over the limit without a Content-Length
    // (or with a wrong one) still hits readRawBody's limit, which can reset the connection instead.
    const tooLarge = "A sync can be up to 2 MB.";
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > SYNC_MAX_BYTES) throw httpError(413, tooLarge);
    let body: any;
    try { body = JSON.parse((await readRawBody(req, SYNC_MAX_BYTES, tooLarge)).toString("utf-8")); } catch (e) { throw e.status ? e : httpError(400, "Invalid JSON"); }
    return sendJson(res, mirror!.sync(link, body));
  }
  if (req.method === "POST" && p === "/api/remote/ack") {
    mirror!.ack(link, await readJsonBody(req));
    return sendJson(res, { ok: true });
  }
  return sendError(res, 404, "Not found");
}

/** POSTs that open something on the server's own screen or ports, refused when hosted. */
const LOCAL_ONLY_POSTS = new Set(["/api/sessions/adopt", "/api/sessions/move", "/api/sessions/folders", "/api/models/routing", "/api/models/start", "/api/models/pull", "/api/models/cancel", "/api/models/delete", "/api/models/prepare", "/api/models/install-ollama", "/api/machine/install", "/api/dictation/install", "/api/dictation/model", "/api/dictation/cancel", "/api/transcribe", "/api/machine/google-client", "/api/knowledge/setup", "/api/knowledge/store-source", "/api/docs/preview", "/api/apps/action", "/api/restart", "/api/onboarding/atlassian-secret"]);

async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, user: string | null) {
  const p = url.pathname;
  const q = (k: string) => url.searchParams.get(k);
  const force = q("force") === "1";
  const runMatch = p.match(RUN_ROUTE);
  // The People page drives kubectl and cloud CLIs with the engineer's own sign-in: never from a hosted dashboard.
  if (HOSTED && p.startsWith("/api/people")) return sendError(res, 400, NOT_HOSTED);
  // Remote control: only a link token gets into /api/remote/*, and it gets into nothing else.
  if (p.startsWith(REMOTE_PREFIX)) return handleRemote(req, res, p, user);
  if (p === "/api/remote-links") {
    // This dashboard's linked computers (link-tokens.ts): hosted only; made and removed by its owner in the browser.
    if (!HOSTED) return sendError(res, 400, "Computers link to a hosted dashboard. Open your hosted dashboard's Settings to link this one.");
    const withStatus = () => linkTokens.list().map((l) => ({ ...l, ...mirror!.linkStatus(l.id) }));
    if (req.method === "GET") return sendJson(res, { links: withStatus() });
    if (req.method !== "POST") return sendError(res, 405, "Method not allowed");
    if (req.headers["x-dash-token"] !== DASH_TOKEN) return sendError(res, 403, "Missing or stale token; reload the page.");
    const body = await readJsonBody(req);
    if (body.action === "create") {
      const made = linkTokens.create(HOSTED.owner || user || "", String(body.label || ""));
      return sendJson(res, { ...made, links: withStatus() }, 201);
    }
    if (body.action === "revoke") {
      const id = String(body.id || "");
      if (!linkTokens.revoke(id)) return sendError(res, 404, "No such linked computer.");
      // Its open link closes and its mirrored runs go.
      mirror!.drop(id);
      live.refresh("runs");
      return sendJson(res, { links: withStatus() });
    }
    return sendError(res, 400, "Unknown action");
  }

  if (req.method === "GET") {
    // A run mirrored from the linked computer (hosted): its page and stream; nothing that needs its files.
    const mirroredMatch = runMatch ?? p.match(RUN_FILE_ROUTE) ?? p.match(RUN_OUTPUT_ROUTE);
    const mirrored = mirroredMatch ? mirroredRun(mirroredMatch[1]) : null;
    if (mirrored) {
      if (runMatch && !runMatch[2]) {
        return sendJson(res, { run: mirrored, events: q("events") === "0" ? [] : mirror!.events(mirrored.id), outputs: [] });
      }
      if (runMatch && runMatch[2] === "stream") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        res.write(": connected\n\n");
        const lastId = parseInt(String(req.headers["last-event-id"] ?? q("after") ?? ""), 10);
        mirror!.subscribe(mirrored.id, res, Number.isFinite(lastId) ? lastId : -1);
        const ping = setInterval(() => res.write(": ping\n\n"), 25000);
        res.on("close", () => clearInterval(ping));
        return;
      }
      return sendError(res, 409, "This run is on your computer.");
    }
    const importMatch = p.match(/^\/api\/runs\/import\/([0-9a-f]+)$/);
    if (importMatch) {
      const job = IMPORT_JOB_ID.test(importMatch[1]) ? importJobs.get(importMatch[1]) : null;
      if (!job) return sendError(res, 404, "No such import (they're kept for an hour).");
      const { at: _at, ...pub } = job;
      return sendJson(res, pub);
    }
    const fileMatch = p.match(RUN_FILE_ROUTE);
    if (fileMatch) return serveRunFile(res, fileMatch[1], decodeURIComponent(fileMatch[2]));
    const outputMatch = p.match(RUN_OUTPUT_ROUTE);
    if (outputMatch) {
      let rel: string;
      try { rel = decodeURIComponent(outputMatch[2]); } catch { return sendError(res, 400, "Bad path"); }
      return serveRunOutput(res, outputMatch[1], rel);
    }
    const mapMatch = p.match(RUN_CHANGE_MAP_ROUTE);
    if (mapMatch) {
      let rel: string;
      try { rel = decodeURIComponent(mapMatch[2]); } catch { return sendError(res, 400, "Bad path"); }
      return serveRunChangeMap(res, mapMatch[1], rel);
    }
    if (p === "/api/settings") return sendJson(res, settingsView());
    if (p === "/api/hosted-link") return HOSTED ? sendError(res, 400, NOT_HOSTED) : sendJson(res, hostedLink.status());
    if (p.startsWith("/api/explore/raw/")) return serveExploreRaw(res, p);
    if (p === "/api/explore/list") return sendJson(res, explore.list(q("path")));
    if (p === "/api/explore/file") return sendJson(res, explore.read(q("path")));
    if (p === "/api/boot") return sendJson(res, bootInfo(user));
    if (p === "/api/update") return sendJson(res, updateCheck.info());
    if (p === "/api/events") return live.subscribe(res);
    if (p === "/api/status") return sendJson(res, await sharedStatus());
    if (p === "/api/overview") return sendJson(res, await getOverview());
    if (p === "/api/inbox") return sendJson(res, await inbox.get(force));
    if (p === "/api/reviews") return sendJson(res, await reviews.list(force));
    if (p === "/api/standup" || p === "/api/standup/draft") {
      const since = sinceParam(q("since"));
      if (!since) return sendError(res, 400, "Invalid since (an ISO time within the last month)");
      if (p === "/api/standup") return sendJson(res, await standup.get(since, force));
      const day = dayParam(q("day"));
      if (!day) return sendError(res, 400, "Invalid day (YYYY-MM-DD)");
      return sendJson(res, standup.savedDraft(since, day));
    }
    if (p === "/api/factory") return sendJson(res, factoryBoard());
    if (p === "/api/factory/config") return sendJson(res, factoryConfigState(!isReader()));
    if (p === "/api/factory/intake") return sendJson(res, await factoryIntake());
    if (p === "/api/factory/audit") {
      // The gate audit log: every decision, assessment and rating (one ticket's with ?ticket=), as JSON or CSV.
      const one = q("ticket") ? factoryTicketParam(q("ticket")) : null;
      if (q("ticket") && !one) return sendError(res, 400, "Invalid ticket id");
      const rows = auditRows(readManifests(undefined, Infinity).manifests, one);
      if (q("format") !== "csv") return sendJson(res, rows);
      const name = `factory-audit${one ? `-${one.replace(/[^\w.-]+/g, "_")}` : ""}-${new Date().toISOString().slice(0, 10)}.csv`;
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" });
      return res.end(auditCsv(rows));
    }
    if (p === "/api/factory/plan") {
      const ticket = factoryTicketParam(q("ticket"));
      if (!ticket) return sendError(res, 400, "Invalid ticket id");
      const file = manifestFile(ticket);
      const m = file ? normalizeManifest(JSON.parse(fs.readFileSync(file, "utf-8"))) : null;
      if (!m) return sendError(res, 404, `${ticket} isn't in the factory.`);
      return sendJson(res, readPlan(m, os.homedir(), listWorkspaces().map((w) => w.path)));
    }
    if (p === "/api/reviews/pr") {
      const repo = repoParam(q("repo"));
      const number = numberParam(q("number"));
      if (!repo || !number) return sendError(res, 400, "Invalid pull request");
      return sendJson(res, await reviews.detail(repo, number));
    }
    if (p === "/api/reviews/locate") {
      // The local copy of a PR's file that Explore and VS Code open from the guided review. Reads git only.
      const repo = repoParam(q("repo"));
      if (!repo) return sendError(res, 400, "Invalid repo");
      return sendJson(res, await locateReviewFile({
        root: MAIN_WORKSPACE_PATH, workspaces: listWorkspaces(), repo,
        branch: q("branch") || "", sha: q("sha") || "", cross: q("cross") === "1", path: q("path") || "", oldPath: q("oldPath") || null, hosted: !!HOSTED,
      }));
    }
    if (p === "/api/reviews/related") {
      // The factory ticket a PR belongs to, with its other PRs: one change across several repos.
      const repo = repoParam(q("repo"));
      const number = numberParam(q("number"));
      if (!repo || !number) return sendError(res, 400, "Invalid pull request");
      return sendJson(res, relatedPrs(readManifests(undefined, Infinity).manifests, `https://github.com/${repo}/pull/${number}`));
    }
    if (p === "/api/reviews/diff" || p === "/api/reviews/guide" || p === "/api/reviews/security" || p === "/api/reviews/agent" || p === "/api/reviews/head" || p === "/api/reviews/threads") {
      const repo = repoParam(q("repo"));
      const number = numberParam(q("number"));
      if (!repo || !number) return sendError(res, 400, "Invalid pull request");
      // The guided review's check for new commits: one small read.
      if (p === "/api/reviews/head") return sendJson(res, await reviews.head(repo, number));
      if (p === "/api/reviews/diff") return sendJson(res, await reviews.diff(repo, number));
      // The PR's review threads, read live as the person (GraphQL through gh).
      if (p === "/api/reviews/threads") return sendJson(res, await reviews.threads(repo, number));
      if (p === "/api/reviews/agent") return sendJson(res, await reviews.savedAgentReview(repo, number, isAgentId(q("agent")) ? (q("agent") as AgentId) : null));
      return sendJson(res, p === "/api/reviews/guide" ? await reviews.savedGuide(repo, number) : await reviews.savedSecurity(repo, number));
    }
    if (p === "/api/usage") return sendJson(res, await usage.get(force));
    // Totals only (no prompts or results): what the hosted router collects for the admins' Reports page.
    if (p === "/api/usage/summary") {
      const days = Math.min(Math.max(parseInt(q("days") || "", 10) || 30, 7), 90);
      // The commands already cached for autocomplete, never a fresh fetch (that starts Claude).
      const knownCommands = Array.isArray(usage.commands) && usage.commands.length
        ? new Set<string>(usage.commands.map((c: any) => String(c?.name || "").toLowerCase()).filter(Boolean))
        : null;
      return sendJson(res, usageSummary({ runs: runs.list(), tokenDays: (await usageHistory.report(days)).days, limits: usage.history(14), knownCommands, days }));
    }
    if (p === "/api/usage/history") {
      const days = Math.min(Math.max(parseInt(q("days") || "", 10) || 30, 7), 90);
      if (force) await usageHistory.refresh(true);
      return sendJson(res, {
        tokens: await usageHistory.report(days),
        limits: usage.history(Math.min(days, 14)),
        runs: runsByDay(days),
      });
    }
    if (p === "/api/commands") return sendJson(res, { commands: await usage.listCommands() });
    if (p === "/api/issues" || p === "/api/linear/issues") return sendJson(res, await getIssues(force));
    if (p === "/api/issues/issue" || p === "/api/linear/issue") {
      const id = ticketParam(q("id"));
      if (!id) return sendError(res, 400, "Invalid ticket id");
      return sendJson(res, await trackers.get().issue(id));
    }
    if (p === "/api/machine") {
      const report = await machine.get(force);
      if (appsConfig().setup || !report) return sendJson(res, report);
      // No setup step in apps.json: a "Run setup" button would only fail, so point at compose instead.
      return sendJson(res, {
        ...report,
        checks: report.checks.map((c) => (c.action === "setup"
          ? { ...c, action: undefined, fix: c.fix === "Run setup" ? "docker compose up -d  (in the folder with the compose file)" : c.fix }
          : c)),
      });
    }
    if (p === "/api/repos") return sendJson(res, await reposStatus(MAIN_WORKSPACE_PATH));
    if (p === "/api/snapshot") {
      // A source this engine has no adapter for is a state the Repos page explains (label null), not an error;
      // connect, download and publish still refuse it.
      let source: SnapshotSource | null = null;
      try { source = snapshotSource(); } catch { source = null; }
      return sendJson(res, await snapshotStatus(MAIN_WORKSPACE_PATH, source, force));
    }
    if (p === "/api/profile") return sendJson(res, profileInfo());
    if (p === "/api/onboarding") return sendJson(res, await onboarding.get(force));
    if (p === "/api/apps/jobs") return sendJson(res, jobsView());
    if (p === "/api/apps/log") {
      const job = q("job");
      const files = job ? launcher.log(job) : launcher.appLog(q("workspace"), q("app"));
      return files ? sendJson(res, { files }) : sendError(res, 404, "No log");
    }
    if (p === "/api/docs") {
      const defs = docSources().sources;
      const stale = knowledge.staleCounts();
      const sites = docSites.list().map((s) => {
        const store = s.kind === "store" ? knowledge.storeStatus(s.key) : null;
        // A connected store keeps itself fresh while people use the page.
        if (store && store.connected) knowledge.sync(s.key).catch(() => {});
        return {
          ...s, stale: stale[s.key] || 0, store,
          // "Use <source>" in Ask and the launch dialog: searchable external sources, and stores with a copy.
          searchable: s.kind === "store" ? !!(store && store.files) : !!docsProviders.get(defs.find((d) => d.key === s.key)),
        };
      });
      return sendJson(res, { sites, areas: docAreas() });
    }
    if (p === "/api/knowledge/notes") {
      const key = String(q("source") || "");
      const src = knowledge.source(key);
      if (src.kind === "store") knowledge.sync(key).catch(() => {});
      const notes = knowledge.notesWithFreshness(key);
      const tags: Record<string, number> = {};
      for (const n of notes) for (const t of n.tags) tags[t] = (tags[t] || 0) + 1;
      return sendJson(res, { source: key, notes, tags, store: src.kind === "store" ? knowledge.storeStatus(key) : null });
    }
    if (p === "/api/knowledge/note") return sendJson(res, knowledge.read(q("source"), q("rel")));
    if (p === "/api/knowledge/setup") return sendJson(res, knowledgeSetup());
    if (p === "/api/knowledge/image") {
      const img = knowledge.imageFile(q("source"), q("rel"));
      if (!img) return sendError(res, 404, "No such image");
      // An SVG can carry script: sandboxed, like run files.
      res.writeHead(200, { "Content-Type": img.type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" });
      fs.createReadStream(img.file).pipe(res);
      return;
    }
    if (p === "/api/docs/external") return sendJson(res, await externalDocsStatus(q("site")));
    if (p === "/api/docs/external/search") {
      const { provider } = externalDocs(q("site"));
      const spaces = String(q("spaces") || "").split(",").map((s) => s.trim()).filter(Boolean);
      const limit = Math.min(50, Math.max(1, parseInt(q("limit") || "", 10) || 25));
      return sendJson(res, { hits: await viaProvider(() => provider.search(String(q("q") || "").slice(0, 200), spaces, limit)) });
    }
    if (p === "/api/docs/external/page") {
      const { provider } = externalDocs(q("site"));
      return sendJson(res, await viaProvider(() => provider.page(String(q("id") || ""))));
    }
    if (p === "/api/docs/external/search-all") {
      // Global search: every connected source, a few hits each; a failing source is left out.
      const text = String(q("q") || "").trim().slice(0, 200);
      if (text.length < 3) return sendJson(res, { groups: [] });
      const groups = [];
      await Promise.all(docSources().sources.map(async (s) => {
        const provider = docsProviders.get(s);
        if (!provider || !provider.status().connected) return;
        try { groups.push({ site: s.key, name: s.name, hits: await provider.search(text, [], 5) }); } catch {}
      }));
      return sendJson(res, { groups: groups.filter((g) => g.hits.length) });
    }
    if (p === "/api/docs/pages") {
      const site = String(q("site") || "");
      const info = docSites.list().find((s) => s.key === site);
      if (!info) return sendError(res, 404, `Unknown docs site ${site}`);
      return sendJson(res, { site: info, pages: search.pages(site) });
    }
    if (p === "/api/links") return sendJson(res, readLinks(MAIN_WORKSPACE_PATH));
    if (p === "/api/readme") {
      const r = readRepoReadme(MAIN_WORKSPACE_PATH, q("repo"));
      return r ? sendJson(res, r) : sendError(res, 404, "No README in that repo");
    }
    if (p === "/api/infrastructure") return sendJson(res, infrastructure(MAIN_WORKSPACE_PATH));
    if (p === "/api/atlassian/status") {
      const issues = workspaceConfig().issues;
      return sendJson(res, { ...atlassian.get().status(), jira: issues.kind === "jira" ? trackers.get().status().connected : null });
    }
    // A hosted dashboard's sign-in callback: the person's own browser, sent back by Atlassian or the meeting tool.
    const oauth = /^\/api\/oauth\/([a-z]+)\/callback$/.exec(p);
    if (oauth) {
      const back = HOSTED ? `${HOSTED.publicOrigin}/` : "/";
      if (!HOSTED || p !== hostedCallbackPath(oauth[1])) return sendError(res, 404, "Not found");
      if (oauth[1] === "atlassian") {
        await atlassian.get().signInCallback(url, res, back);
        return atlassianChanged();
      }
      const source = meetings.get();
      if (source && source.kind === oauth[1] && source.signInCallback) return source.signInCallback(url, res, back);
      return sendCallbackPage(res, 404, false, "There's no sign-in waiting for that here. Start again from the dashboard.", back);
    }
    if (p === "/api/meetings/status") return sendJson(res, meetings.status());
    if (p === "/api/meetings/connect-help") return sendMeetings(res, async (s) => s.connectHelp());
    if (p === "/api/meetings/list") {
      const cursor = String(q("cursor") || "");
      if (cursor.length > 2000) return sendError(res, 400, "Invalid cursor");
      return sendMeetings(res, async (s) => {
        const page = await s.listMeetings(cursor ? { cursor } : {});
        return { ...page, meetings: await meetingLinks.attach(s.kind, page.meetings, trackers.get()) };
      });
    }
    if (p === "/api/meetings/meeting") {
      const id = meetingIdParam(q("id"));
      if (!id) return sendError(res, 400, "Invalid meeting id");
      // The validated id, whatever the tool's answer says, is the one the tracker search uses.
      return sendMeetings(res, async (s) => (await meetingLinks.attach(s.kind, [{ ...(await s.meeting(id)), id }], trackers.get()))[0]);
    }
    if (p === "/api/people") return sendJson(res, await people.view(force));
    if (p === "/api/memory") return sendJson(res, memory.list());
    if (p === "/api/agents") return sendJson(res, { agents: await agentsNow(force) });
    if (p === "/api/models") return sendJson(res, await models.view(force));
    if (p === "/api/connections/agent") return sendJson(res, await agentConnections(otherAgent(q("agent"))));
    if (p === "/api/connections") return sendJson(res, await connections.list({ wait: q("wait") === "1", force }));
    if (p === "/api/connections/denied") {
      const run = runs.get(q("run") || "");
      if (!run) return sendError(res, 404, "No such run");
      return sendJson(res, { connections: await connections.denied(run.deniedTools || [], samePath(run.cwd, MAIN_WORKSPACE_PATH)) });
    }
    if (p === "/api/search") {
      const limit = Math.min(parseInt(q("limit") || "", 10) || 40, 100);
      return sendJson(res, search.query(String(q("q") || "").slice(0, 200), { source: q("source") || undefined, site: q("site") || undefined, limit }));
    }
    if (p === "/api/search/stats") return sendJson(res, search.stats());
    if (p === "/api/search/doc") {
      const d = search.doc(String(q("id") || ""));
      return d ? sendJson(res, d) : sendError(res, 404, "Not in the index");
    }
    if (p === "/api/deck") return sendJson(res, deckView());
    if (p === "/api/routines") return sendJson(res, routinesView());
    if (p === "/api/bots") return sendJson(res, botsView());
    if (p === "/api/dictation") return sendJson(res, dictationView());
    const botIcon = p.match(/^\/api\/bots\/([a-z0-9-]+)\/icon$/);
    if (botIcon) {
      const icon = bots.iconFile(botIcon[1]);
      if (!icon) return sendError(res, 404, "No icon");
      // An SVG can carry script: sandboxed, like run files (and it was sanitised when saved).
      res.writeHead(200, { "Content-Type": icon.type, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
      fs.createReadStream(icon.file).pipe(res);
      return;
    }
    if (p === "/api/sessions") {
      if (HOSTED) return sendJson(res, { sessions: [] } satisfies TerminalSessionsResponse);
      const now = Date.now();
      const all = listWorkspaces();
      const folders = sessionFolders();
      const movedTo = new Map(runs.list().filter((r) => r.movedFrom?.session).map((r) => [r.movedFrom!.session!, r.id]));
      const sessions: TerminalSession[] = terminalSessions(all, { folders }).map((s) => ({
        sessionId: s.sessionId, cwd: s.cwd, label: s.label, branch: s.branch, entrypoint: s.entrypoint,
        startedAt: s.startedAt, lastActivityAt: s.lastActivityAt,
        workspace: workspaceOfFolder(s.cwd, all), folder: outsideFolder(s.cwd, folders, all), movedTo: movedTo.get(s.sessionId) ?? null,
        live: now - Date.parse(s.lastActivityAt) < TERMINAL_QUIET_MS,
      }));
      return sendJson(res, { sessions } satisfies TerminalSessionsResponse);
    }
    if (p === "/api/sessions/folders") {
      if (HOSTED) return sendJson(res, { folders: [], suggestions: [] } satisfies SessionFoldersResponse);
      const folders = sessionFolders();
      const skip = [...listWorkspaces().map((w) => w.path), ...folders.map((f) => f.path)];
      return sendJson(res, { folders, suggestions: suggestFolders(claudeDir(), skip) } satisfies SessionFoldersResponse);
    }
    if (p === "/api/runs") {
      const limit = Math.min(parseInt(q("limit") || "", 10) || 100, 500);
      return sendJson(res, { runs: runs.list().slice(0, limit), stats: runs.stats(), ...remoteRuns(limit), ...(mirror ? { remoteLinks: mirror.remoteLinks() } : {}) });
    }
    if (runMatch && !runMatch[2]) {
      const meta = runs.get(runMatch[1]);
      if (!meta) return sendError(res, 404, "Unknown run");
      // ?events=0: the run page gets the events from the stream's replay instead.
      return sendJson(res, { run: meta, events: q("events") === "0" ? [] : runs.events(meta.id), outputs: attachments.outputs(meta.id) });
    }
    if (runMatch && runMatch[2] === "changes") {
      const meta = runs.get(runMatch[1]);
      if (!meta) return sendError(res, 404, "Unknown run");
      // ?base=branch: against where each branch left main, ignoring the run's snapshots (the Factory gate's review of the whole ticket).
      // Still fresh: answered without reading the run's events (megabytes on a long run).
      const cached = force ? null : runChanges.cached(meta, q("base") === "branch");
      if (cached) return sendJson(res, cached);
      const events = runs.events(meta.id);
      return sendJson(res, await runChanges.changes(meta, events, force, runWorktree(meta, events), q("base") === "branch"));
    }
    if (runMatch && runMatch[2] === "md-file") {
      const meta = runs.get(runMatch[1]);
      if (!meta) return sendError(res, 404, "Unknown run");
      // Relative paths and bare names: the worktree the run worked in, the folder it started in, its
      // outputs folder, ~/.claude/plans and the files it read or edited; its own folders win, else the newest.
      // The outputs folder counts only while it's a plain folder (a run could swap in a link).
      const events = runs.events(meta.id);
      const worktree = runWorktree(meta, events);
      const outputs = attachments.outputsRoot(meta.id);
      const plans = path.join(os.homedir(), ".claude", "plans");
      const finished = !runs.live.has(meta.id) && meta.status !== "running" && meta.status !== "waiting";
      // "Cleaned up" only when nothing is there at all: a link swapped in its place is not that.
      const outputsGone = !outputs && (() => { try { fs.lstatSync(attachments.outputsDir(meta.id)); return false; } catch (e: any) { return e?.code === "ENOENT"; } })();
      return sendJson(res, readRunMarkdown(String(q("path") || ""), {
        home: os.homedir(), bases: [...(worktree ? [worktree.path] : []), meta.cwd],
        roots: [...listWorkspaces().map((w) => w.path), ...(outputs ? [outputs] : [])],
        known: touchedPaths(events),
        searchDirs: [...(outputs ? [{ path: outputs, label: "this run's outputs folder", deep: true }] : []), { path: plans, label: "~/.claude/plans" }],
        outputsCleaned: finished && outputsGone,
      }));
    }
    if (runMatch && runMatch[2] === "diff") {
      const meta = runs.get(runMatch[1]);
      if (!meta) return sendError(res, 404, "Unknown run");
      const repo = String(q("repo") || ""), file = String(q("file") || "");
      if (!repo || !file || file.includes("..") || path.isAbsolute(file)) return sendError(res, 400, "Missing or invalid repo/file");
      const events = runs.events(meta.id);
      return sendJson(res, { diff: await runChanges.fileDiff(meta, events, repo, file, runWorktree(meta, events), q("base") === "branch") });
    }
    if (runMatch && runMatch[2] === "continuation") {
      const cont = runs.continuation(runMatch[1]);
      return cont ? sendJson(res, cont) : sendError(res, 409, "Run is still running or unknown");
    }
    if (runMatch && runMatch[2] === "stream") {
      if (!runs.get(runMatch[1])) return sendError(res, 404, "Unknown run");
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      res.write(": connected\n\n");
      // A reconnect (Last-Event-ID) or a client that already has the events up to ?after: send only what came after.
      const lastId = parseInt(String(req.headers["last-event-id"] ?? q("after") ?? ""), 10);
      runs.subscribe(runMatch[1], res, Number.isFinite(lastId) ? lastId : -1);
      const ping = setInterval(() => res.write(": ping\n\n"), 25000);
      res.on("close", () => clearInterval(ping));
      return;
    }
    if (p === "/api/git") {
      const ws = workspaceBySlug(q("workspace"));
      if (!ws) return sendError(res, 404, "Unknown workspace");
      return sendJson(res, await getWorkspaceGitInfo(ws.path));
    }
    if (p === "/api/diff") {
      const ws = workspaceBySlug(q("workspace"));
      const repo = q("repo"), file = q("file");
      if (!ws || !repo || !file) return sendError(res, 400, "Missing parameters");
      if (!/^[\w.-]+$/.test(repo) || repo.includes("..")) return sendError(res, 400, "Invalid repo");
      return sendJson(res, { diff: (await getFileDiff(ws.path, repo, file)) || "" });
    }
    return sendError(res, 404, "Not found");
  }

  if (req.method !== "POST") return sendError(res, 405, "Method not allowed");
  if (req.headers["x-dash-token"] !== DASH_TOKEN) return sendError(res, 403, "Missing or stale token; reload the page.");
  if (p === "/api/transcribe") {
    // Raw-body routes come before the hosted check below: refuse here, before reading the recording.
    if (HOSTED) return sendError(res, 403, "Local dictation runs on the dashboard's own computer, not on a hosted dashboard.");
    // The raw WAV (16 kHz mono, from the page): held in memory for this request only, never written to disk.
    const wav = await readRawBody(req, TRANSCRIBE_MAX_BYTES, "A recording can be up to about 5 minutes.");
    try {
      return sendJson(res, { text: await whisper.transcribe(wav, whisperPrompt(workspaceConfig().dictation.words)) });
    } catch (e) { throw httpError(502, (e as Error).message); }
  }
  const botIconUpload = p.match(/^\/api\/bots\/([a-z0-9-]+)\/icon$/);
  if (botIconUpload) {
    // The raw image (not JSON): PNG, WebP or SVG.
    const data = await readRawBody(req, ICON_MAX_BYTES, `An icon can be up to ${ICON_MAX_BYTES / 1024} KB.`);
    try { bots.setIcon(botIconUpload[1], data); } catch (e) { throw httpError(400, (e as Error).message); }
    return sendJson(res, botsChanged());
  }
  if (p === "/api/attachments") {
    // The raw file (not JSON), named by ?name=.
    const data = await readRawBody(req, MAX_ATTACHMENT_BYTES);
    return sendJson(res, attachments.stage(String(q("name") || "file"), data), 201);
  }
  if (p === "/api/runs/import") {
    // Send to hosted's other end: the raw bundle the import page fetched from the person's computer.
    if (!HOSTED) return sendError(res, 400, "Runs are imported by a hosted dashboard. Use Send to hosted on the run's page instead.");
    const data = await readRawBody(req, MAX_BUNDLE_BYTES);
    return sendJson(res, startImport(data), 202);
  }
  if (p === "/api/explore/save") {
    // Its own reader: a file can be far bigger than readJsonBody's 64 KB.
    let save: any;
    try { save = JSON.parse((await readRawBody(req, MAX_SAVE_BYTES)).toString("utf-8")); } catch (e) { throw e.status ? e : httpError(400, "Invalid JSON"); }
    return sendJson(res, explore.save(save));
  }
  const body = await readJsonBody(req);

  // Before the per-run routes: "/api/runs/delete" would otherwise read as a run called "delete".
  if (p === "/api/runs/delete") {
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    if (ids.length > 5000) throw httpError(400, "Too many runs at once (5000 at most).");
    return sendJson(res, deleteRuns(ids) satisfies DeleteRunsResponse);
  }
  if (p === "/api/runs/delete-older") {
    const days = Number(body.days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw httpError(400, "Days is a whole number from 1 to 3650.");
    const old = runs.olderThan(days);
    if (body.dryRun) return sendJson(res, { count: old.length, deleted: 0, skipped: [] } satisfies DeleteRunsResponse);
    return sendJson(res, deleteRuns(old.map((r) => r.id)) satisfies DeleteRunsResponse);
  }

  // A run mirrored from the linked computer (hosted): a command held for it, under the computer's
  // limits rather than this pod's (so before launchBlocker and attachments.check).
  const mirroredPost = runMatch ? mirroredRun(runMatch[1]) : null;
  if (mirroredPost) {
    const kind = runMatch![2] as RemoteCommandKind | undefined;
    if (!kind || !REMOTE_COMMAND_KINDS.has(kind)) return sendError(res, 409, "Open it on your computer.");
    return sendJson(res, { run: mirror!.command(mirroredPost.id, kind, body) }, 202);
  }

  if (HOSTED && (LOCAL_ONLY_POSTS.has(p) || (runMatch && ["terminal", "send-to-hosted", "send-cancel"].includes(runMatch[2])) || (body.mode === "terminal" && /^\/api\/(issues|linear)\/implement$/.test(p)))) {
    return sendError(res, 400, NOT_HOSTED);
  }
  if (p === "/api/claude/login") {
    // { action: "start" } → { url } to open; { action: "code", code } → { ok, message }.
    if (body.action === "start") return sendJson(res, await claudeLogin.start(user));
    if (body.action === "code") {
      const r = await claudeLogin.finish(String(body.code || ""));
      // The new account brings its own skills (claude.ai organization skills among them).
      if (r.ok) { usage.forgetCommands(); onboarding.refresh(true); }
      return sendJson(res, r);
    }
    if (body.action === "cancel") { claudeLogin.cancel(); return sendJson(res, { ok: true }); }
    return sendError(res, 400, "Unknown action");
  }
  if (p === "/api/github/login") {
    // { action: "start" } → the code to enter on GitHub's device page; "status" is polled until done or failed.
    // Only for someone whose checks include it: an access (or role) whose machine.json `when` leaves
    // out the GitHub CLI has no sign-in, so their runs use only the workspace's read token (GIT_TOKEN).
    if (body.action === "start" && !resolvedSpecs(MAIN_WORKSPACE_PATH, { hosted: !!HOSTED }).specs.some((s) => s.hostedSignIn === "github")) {
      return sendError(res, 403, "Your role doesn't sign in to GitHub here.");
    }
    if (body.action === "start") return sendJson(res, await githubLogin.start(user));
    // The GitHub tracker uses the gh CLI's login: a new or dropped one finds a meeting's tickets differently.
    if (body.action === "status") {
      const s = githubLogin.status();
      if (s.state === "done") { meetingLinks.clear(); onboarding.refresh(true); }
      return sendJson(res, s);
    }
    if (body.action === "cancel") { githubLogin.cancel(); return sendJson(res, { ok: true }); }
    if (body.action === "logout") { try { return sendJson(res, await githubLogin.logout()); } finally { meetingLinks.clear(); } }
    return sendError(res, 400, "Unknown action");
  }
  if (p === "/api/restart") {
    // The restart stops this server, ending any turn in flight (it shows as interrupted; replying carries on).
    restartSelf({ script: path.join(DASHBOARD_DIR, "bin", "dashboard.mjs"), ledgerDir: LEDGER_DIR, env: { ...process.env, WORKSPACE_ROOT } });
    return sendJson(res, { ok: true, interrupted: runs.runningCount() }, 202);
  }
  if (p === "/api/hosted-link") {
    // Remote control, local side: { action: "certificate", pfx (base64), passphrase } | { action: "token", token }
    // | { action: "check" } → the steps | { action: "forget" } | { action: "remote-control", on }.
    // Each answers with the link's status.
    if (HOSTED) return sendError(res, 400, NOT_HOSTED);
    let notice: string | null = null;
    if (body.action === "certificate") {
      const { converted } = hostedLink.saveCertificate(Buffer.from(String(body.pfx || ""), "base64"), String(body.passphrase ?? ""));
      if (converted) notice = "Certificate added. It used the older encryption phones need, so a modern copy was made for this dashboard; keep the original for your phone.";
      if (hostedLink.remoteControl()) remoteLink?.restart(); // new credentials: a refused link tries again
    }
    else if (body.action === "token") {
      hostedLink.saveToken(String(body.token || ""));
      if (hostedLink.remoteControl()) remoteLink?.restart();
    }
    else if (body.action === "check") await hostedLink.check();
    else if (body.action === "forget") {
      // With Remote control on, a last sync tells the hosted dashboard first (best effort, bounded).
      if (hostedLink.remoteControl()) await remoteLink?.turnOff();
      else remoteLink?.stop();
      hostedLink.forget();
    }
    else if (body.action === "remote-control") {
      if (typeof body.on !== "boolean") return sendError(res, 400, "Expected on: true or false.");
      hostedLink.setRemoteControl(body.on);
      if (body.on) remoteLink?.restart();
      else await remoteLink?.turnOff(); // a last sync tells the hosted dashboard (best effort, bounded)
    }
    else return sendError(res, 400, "Unknown action");
    return sendJson(res, { ...hostedLink.status(), notice });
  }
  if (p === "/api/sessions/adopt") return sendJson(res, { run: adoptSession(String(body.sessionId || "")) }, 201);
  if (p === "/api/sessions/move") return sendJson(res, { run: moveSession(String(body.sessionId || "")) }, 201);
  if (p === "/api/sessions/folders") {
    // Suggestions aren't worked out again here (they read every project folder): the page drops the one just added.
    return sendJson(res, { folders: saveSessionFolders(body.folders) });
  }
  if (p === "/api/runs") {
    // A run that uses a knowledge store reads the latest notes: sync them first (briefly; a slow store doesn't hold the run up).
    const stores = (Array.isArray(body.docSources) ? body.docSources.map(String) : []).filter((k) => docSources().sources.some((s) => s.key === k && s.kind === "store"));
    if (stores.length) await Promise.race([Promise.allSettled(stores.map((k) => knowledge.sync(k, true))), new Promise((r) => setTimeout(r, 10_000))]);
    return sendJson(res, { run: launchRun(body, "manual") }, 201);
  }
  // reply, the queue, plan mode and cancel go through the run actions Remote control's commands use too.
  if (runMatch && runMatch[2] === "reply") return sendJson(res, { run: replyToRun(runMatch[1], body) });
  if (runMatch && runMatch[2] === "rename") return sendJson(res, { run: runs.rename(runMatch[1], body.label) });
  if (runMatch && QUEUE_ACTIONS.has(runMatch[2])) return sendJson(res, { run: queueAction(runMatch[1], runMatch[2] as QueueAction, body) });
  if (p === "/api/settings") {
    try {
      deck.savePersonal({ limits: body.limits, defaults: body.defaults, issues: body.issues }, { models: (m) => MODEL_RE.test(m) || isRoutedId(m), efforts: EFFORTS });
    } catch (e) {
      return sendError(res, 400, e.message);
    }
    // A shorter retention applies right away.
    if (body.limits && "keepAttachmentsDays" in body.limits) cleanupAttachments();
    return sendJson(res, settingsView());
  }
  if (runMatch && runMatch[2] === "plan-mode") return sendJson(res, { run: setRunPlanMode(runMatch[1], !!body.on) });
  if (runMatch && runMatch[2] === "cancel") {
    cancelRun(runMatch[1]);
    return sendJson(res, { ok: true });
  }
  if (runMatch && runMatch[2] === "verdict") {
    const verdict = body.verdict === "good" || body.verdict === "needed-fix" ? body.verdict : null;
    const meta = runs.setVerdict(runMatch[1], verdict);
    return meta ? sendJson(res, { run: meta }) : sendError(res, 409, "Run not found or still running");
  }
  if (runMatch && runMatch[2] === "flag") return sendJson(res, { run: runs.setFlag(runMatch[1], !!body.flagged) });
  if (runMatch && runMatch[2] === "watch-stop") return sendJson(res, { run: runs.stopWatch(runMatch[1]) });
  // A check watch runs a command Claude wrote: nothing runs until you approve it here.
  if (runMatch && runMatch[2] === "watch-approve") return sendJson(res, { run: runs.approveWatch(runMatch[1], { startedAt: body.startedAt, command: body.command }) });
  // Routines (the Loops page): your own are created, changed and deleted here; a team one is changed in deck.json, or switched off for you.
  if (p === "/api/routines") {
    const input = body.routine && typeof body.routine === "object" ? body.routine : body;
    const team = !!input.id && routines.isTeam(String(input.id));
    if (team) {
      // deck.json is the team's config: full access only, and never from a hosted dashboard's copy of the workspace.
      if (HOSTED) return sendError(res, 403, "Team routines are changed from a local dashboard (deck.json in the repo); you can switch this one off for yourself.");
      if (isReader()) return sendError(res, 403, "Changing a team routine needs full access; yours is read-only (Settings → Access).");
    }
    const routine = routines.save(input, { base: body.base });
    if (team) live.refresh("deck");
    return sendJson(res, { routine, ...routinesChanged() });
  }
  if (p === "/api/routines/from-run") {
    // Create the routine Claude proposed in a run (its <<ROUTINE>> block), with any edits made on the run page.
    const meta = runs.get(String(body.runId || ""));
    const proposal = meta?.routineProposal;
    if (!meta || !proposal) throw httpError(404, "This run hasn't proposed a routine.");
    if (proposal.error) throw httpError(400, proposal.error);
    if (proposal.routineId && routines.get(proposal.routineId)) throw httpError(409, "That routine was already created.");
    const edits = body.routine && typeof body.routine === "object" ? body.routine : {};
    const routine = routines.save({ ...proposal.routine, ...edits, id: undefined });
    return sendJson(res, { routine, run: runs.markRoutineCreated(meta.id, routine.id), ...routinesChanged() });
  }
  if (p === "/api/bots/from-run") {
    // Create the bot Claude proposed in a run (its <<BOT>> block). A personal bot; share it later.
    const meta = runs.get(String(body.runId || ""));
    const proposal = meta?.botProposal;
    if (!meta || !proposal) throw httpError(404, "This run hasn't proposed a bot.");
    if (proposal.error) throw httpError(400, proposal.error);
    if (proposal.botId && bots.get(proposal.botId)) throw httpError(409, "That bot was already created.");
    let bot;
    try { bot = bots.save({ ...proposal.bot, id: undefined }); } catch (e) { throw httpError(400, (e as Error).message); }
    return sendJson(res, { ...botsChanged(), bot, run: runs.markBotCreated(meta.id, bot.id) });
  }
  // Bots: yours are created, changed and deleted here; the team's change through a PR.
  if (p === "/api/bots") {
    const input = body.bot && typeof body.bot === "object" ? body.bot : body;
    let bot;
    try { bot = bots.save(input); } catch (e) { throw httpError(400, (e as Error).message); }
    // A new or changed Jira search reads its baseline now, so the page shows what it finds (or why it can't).
    const saved = bots.get(bot.id);
    if (!bot.jira) jiraTriggers.forget(bot.id);
    else if (saved && jiraTriggers.isOn(saved)) await jiraTriggers.check(saved.bot);
    return sendJson(res, { ...botsChanged(), bot });
  }
  if (p === "/api/bots/icon-generate") {
    // Claude draws one (a short call with no tools); nothing is saved until the page uploads it.
    const name = String(body.name || "").trim().slice(0, 40);
    if (!name) throw httpError(400, "Give the bot a name first.");
    let answer: string;
    try {
      answer = await askClaude(iconPrompt({ name, description: String(body.description || "").slice(0, 200), instructions: String(body.instructions || "") }), { model: "haiku", timeoutMs: 90_000 });
    } catch (e) { throw httpError(502, `Couldn't draw one: ${(e as Error).message}`); }
    try { return sendJson(res, { svg: svgFromAnswer(answer) }); } catch (e) { throw httpError(502, (e as Error).message); }
  }
  const shareMatch = p.match(/^\/api\/bots\/([a-z0-9-]+)\/share$/);
  if (shareMatch) {
    // Share to team: a run opens a PR adding the bot's folder to .claude/dashboard/bots (git and gh,
    // the workspace's conventions). Nothing changes here until that PR merges.
    const found = bots.get(shareMatch[1]);
    if (!found) throw httpError(404, `No bot ${shareMatch[1]}.`);
    if (found.source === "team") throw httpError(400, `${found.bot.name} is already the team's.`);
    if (found.problem) throw httpError(400, `Fix it first: ${found.problem}`);
    const fromDir = path.join(bots.personalDir, found.bot.id);
    const teamDir = path.relative(MAIN_WORKSPACE_PATH, bots.teamDir) || bots.teamDir;
    const run = launchRun({
      prompt: sharePrompt(found.bot, { fromDir, teamDir }),
      label: `Share ${found.bot.name} with the team`,
      workspace: "main",
      permissionMode: "auto",
      planMode: false,
    }, "manual", { addDirs: [fromDir] });
    return sendJson(res, { run }, 201);
  }
  const jiraMatch = p.match(/^\/api\/bots\/([a-z0-9-]+)\/jira$/);
  if (jiraMatch) {
    // Turn a bot's Jira trigger on or off here (a team bot's starts off); on reads its baseline now.
    const found = bots.get(jiraMatch[1]);
    if (!found) throw httpError(404, `No bot ${jiraMatch[1]}.`);
    if (!found.bot.jira) throw httpError(400, `${found.bot.name} has no Jira search.`);
    jiraTriggers.setOn(found.bot.id, !!body.on);
    if (body.on && !found.problem) await jiraTriggers.check(found.bot);
    return sendJson(res, botsChanged());
  }
  const botMatch = p.match(/^\/api\/bots\/([a-z0-9-]+)\/(delete|clear-memory|icon-remove)$/);
  if (botMatch) {
    const [, id, action] = botMatch;
    try {
      if (action === "clear-memory") bots.clearMemory(id);
      else if (action === "icon-remove") bots.removeIcon(id);
      else {
        bots.remove(id);
        // Its schedules go with it (yours; a team routine naming it shows the bot is gone).
        for (const { routine, source } of routines.list()) if (source === "personal" && routine.bot === id) routines.remove(routine.id);
        routinesChanged();
      }
    } catch (e) { throw httpError(400, (e as Error).message); }
    return sendJson(res, botsChanged());
  }
  const routineMatch = p.match(/^\/api\/routines\/([a-z0-9-]+)\/(delete|enabled|run)$/);
  if (routineMatch) {
    const [, id, action] = routineMatch;
    if (action === "delete") routines.remove(id);
    if (action === "enabled") routines.setEnabled(id, !!body.on);
    const last = action === "run" ? scheduler.runNow(id) : undefined;
    return sendJson(res, { ...(last ? { last } : {}), ...routinesChanged() });
  }
  if (runMatch && runMatch[2] === "terminal") {
    handoffs.drop(runMatch[1]); // a send in flight can't be fetched or confirmed any more
    const meta = runs.handOff(runMatch[1]);
    // Give a just-killed turn a moment to release the session before the terminal resumes it.
    if (meta && runs.live.has(meta.id)) await new Promise((r) => setTimeout(r, 1500));
    return sendJson(res, { ...(await openTerminalForRun(meta)), run: runs.get(meta.id) });
  }
  if (runMatch && runMatch[2] === "send-to-hosted") {
    const target = hostedUrl();
    if (!target) return sendError(res, 400, "No hosted dashboard is set: add its address as \"url\" in .claude/dashboard/hosting.json.");
    const id = runMatch[1];
    const meta = runs.beginSend(id); // locks the run; throws if it can't go
    // This send, from here to its confirm: packing takes a while (git fetches), and the send can be
    // cancelled or continued in a terminal meanwhile, or replaced by a newer one.
    const attempt = meta.handoffPendingAt!;
    try {
      const { bundle, warnings } = await buildBundle({
        meta,
        metaFile: runs.metaFile(id),
        eventsFile: runs.eventsFile(id),
        transcript: runs.transcriptPath(meta.sessionId),
        attachmentsDir: attachments.runDir(id),
        workspaceRoot: MAIN_WORKSPACE_PATH,
        worktree: runWorktree(meta, runs.events(id)),
        engineVersion: VERSION,
      });
      // Called off while packing: this pack is stale, and publishing it could take over a newer send.
      if (runs.get(id)?.handoffPendingAt !== attempt) {
        return sendError(res, 409, "The send was cancelled (or the run continued in a terminal) while it was being packed.");
      }
      const token = handoffs.create(id, bundle, attempt);
      const from = `http://localhost:${DASHBOARD_PORT}`;
      const url = `${target}/import-run?from=${encodeURIComponent(from)}&run=${encodeURIComponent(id)}&t=${token}`;
      return sendJson(res, { url, warnings, bytes: bundle.length, run: runs.get(id) });
    } catch (e) {
      runs.cancelSend(id, attempt); // only this send: a newer one stays locked
      throw e;
    }
  }
  if (runMatch && runMatch[2] === "send-cancel") {
    handoffs.drop(runMatch[1]);
    return runs.cancelSend(runMatch[1]) ? sendJson(res, { run: runs.get(runMatch[1]) }) : sendError(res, 409, "This run isn't being sent.");
  }
  // A meeting's tracker tickets were found with the old connection: search again with the new one.
  if (p === "/api/issues/connect" || p === "/api/linear/connect") {
    try { return sendJson(res, await trackers.get().connect(body.key)); } finally { meetingLinks.clear(); }
  }
  if (p === "/api/issues/disconnect" || p === "/api/linear/disconnect") {
    try { return sendJson(res, trackers.get().disconnect()); } finally { meetingLinks.clear(); }
  }
  if (p === "/api/atlassian/disconnect") {
    // Issues and Docs fall back to each other's Atlassian key, so forgetting one forgets both; and the sign-in, which both use.
    const out = forgetAtlassianKeys(LEDGER_DIR);
    if (workspaceConfig().issues.kind === "jira") { trackers.get().disconnect(); meetingLinks.clear(); }
    for (const src of docSources().sources) { const dp = docsProviders.get(src); if (dp && dp.kind === "confluence") dp.disconnect(); }
    const { note } = atlassian.get().disconnect();
    atlassianChanged();
    return sendJson(res, note ? { ...out, note } : out);
  }
  if (p === "/api/atlassian/sign-in") {
    // Shaped like /api/meetings/sign-in: start → the page to open; finish → the address the browser ended on.
    const auth = atlassian.get();
    if (body.action === "start") return sendJson(res, await auth.signInStart());
    if (body.action === "status" || body.action === "finish") {
      const st = body.action === "status" ? auth.signInStatus() : await auth.signInFinish(String(body.url || ""));
      if (st.done && st.ok) { atlassianChanged(); onboarding.refresh(); }
      return sendJson(res, st);
    }
    if (body.action === "cancel") { auth.signInCancel(); return sendJson(res, { ok: true }); }
    return sendError(res, 400, "Unknown action");
  }
  if (p === "/api/issues/implement" || p === "/api/linear/implement") {
    const ticket = ticketParam(body.ticket);
    if (!ticket) return sendError(res, 400, "Invalid ticket id");
    if (isReader()) return sendError(res, 403, "Implement needs full access; yours is read-only (Settings → Access).");
    // Only implement-state issues of issues.implementTeams do code work; refuse the rest.
    const known = ((await getIssues(false)).issues || []).find((i) => i.id === ticket);
    if (known && !known.canImplement) {
      const teams = issuesConfig().issues.implementTeams;
      return sendError(res, 400, teams.length && !teams.includes(known.team)
        ? `${ticket} is a ${known.team} issue; Implement is only for ${teams.join(", ")}.`
        : `${ticket} is ${known.state}; Implement is for ${trackers.config().implementStates.join(" / ")} issues.`);
    }
    if (body.mode === "terminal") {
      let prompt: string;
      try { prompt = deck.implementPrompt(ticket); } catch (e) { return sendError(res, 400, e.message); }
      const command = `claude ${terminalArg(nativeArgSafe(prompt))}`;
      const r = await openTerminal(command, MAIN_WORKSPACE_PATH, `Claude · Implement ${ticket}`, "Session ended. You can close this window.");
      return sendJson(res, { opened: r.opened, command });
    }
    // Headless. Its open questions come back as "waiting" (Needs your answer) unless
    // options.auto is set, which appends --auto so it decides them and notes them on the ticket.
    const options = typeof body.auto === "boolean" ? { auto: body.auto } : {};
    return sendJson(res, { run: launchRun({ presetId: deck.config().issues.implementPreset, args: { ticket }, options, ...(isAgentId(body.agent) ? { agent: body.agent } : {}) }, "issues") }, 201);
  }
  if (p === "/api/issues/explain" || p === "/api/linear/explain") {
    const ticket = ticketParam(body.ticket);
    if (!ticket) return sendError(res, 400, "Invalid ticket id");
    const issue = await trackers.get().issue(ticket);
    const run = launchRun({
      prompt: explainPrompt(issue), planMode: true, workspace: "main",
      model: body.model, effort: body.effort, trigger: "explain",
      ...(isAgentId(body.agent) ? { agent: body.agent } : {}),
    }, "explain");
    return sendJson(res, { run }, 201);
  }
  if (p === "/api/standup/draft") {
    // Spends Claude usage (a small model), like a PR summary: no full-access gate. Nothing is posted.
    const since = sinceParam(body.since);
    const day = dayParam(body.day);
    if (!since || !day) return sendError(res, 400, "Invalid since or day");
    return sendJson(res, await standup.draft(since, day, body.force === true));
  }
  if (p === "/api/reviews/summary") {
    // Spends Claude usage (a small model), like a manual run: no full-access gate.
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    return sendJson(res, await reviews.summary(repo, number, body.force === true));
  }
  if (p === "/api/reviews/guide" || p === "/api/reviews/security") {
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    const force = body.force === true;
    return sendJson(res, p === "/api/reviews/guide" ? await reviews.guide(repo, number, force) : await reviews.security(repo, number, force));
  }
  if (p === "/api/reviews/agent") {
    // One headless turn of the chosen agent; it can only read the PR (agent-review.ts).
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    const id = isAgentId(body.agent) ? body.agent : "claude";
    const status = (await agentsNow()).find((a) => a.id === id);
    if (!status || status.problem) return sendError(res, 400, status?.problem || "That agent isn't available.");
    return sendJson(res, await reviews.agentReview(repo, number, id, status.label, body.force === true));
  }
  if (p === "/api/factory/gate") {
    // A person's decision at a gate a ticket waits at; approving carries the work on (a new implement run).
    if (isReader()) return sendError(res, 403, "Deciding a factory gate needs full access; yours is read-only (Settings → Access).");
    const ticket = factoryTicketParam(body.ticket);
    if (!ticket) return sendError(res, 400, "Invalid ticket id");
    // The ticket's own run may be asking about this gate right now: it's answered there, not here.
    // Checked before, inside the manifest's lock, and again right before carrying on.
    const goingRun = () => factoryRuns().find((r) => r.implement && r.ticket && r.ticket.toLowerCase() === ticket.toLowerCase() && (r.status === "running" || r.status === "waiting"));
    const refuseIfGoing = () => {
      const going = goingRun();
      if (going) throw httpError(409, `${ticket}'s run is still going${going.status === "waiting" ? " and asking a question" : ""}: decide there (Activity), or stop it first.`);
    };
    const key = ticket.toLowerCase();
    if (deciding.has(key)) return sendError(res, 409, `${ticket} is being decided already.`);
    deciding.add(key);
    try {
      refuseIfGoing();
      const by = person(user);
      const note = typeof body.note === "string" ? body.note : null;
      // Overriding an automatic approval: recorded as this person's rejection; nothing carries on.
      if (body.override === true) {
        await overrideGateDecision(ticket, body.gate, by, note, { guard: refuseIfGoing });
        live.refresh("factory");
        return sendJson(res, { by, run: null, launchError: null });
      }
      const m = await recordGateDecision(ticket, body.gate, body.decision, by, note, { guard: refuseIfGoing });
      let run = null, continued = false, launchError = null;
      // The merge gate is decided on the code host: approving records it, it never starts a run.
      if (body.decision === "approved" && body.resume !== false && body.gate !== "merge") {
        try {
          refuseIfGoing();
          ({ run, continued } = carryTicketOn(m.ticket, m.mode === "autonomous", body.gate, by, note));
        } catch (e) { launchError = (e as Error).message; }
      }
      live.refresh("factory");
      return sendJson(res, { by, run, continued, launchError } satisfies FactoryGateResult);
    } finally {
      deciding.delete(key);
    }
  }
  if (p === "/api/factory/intake") {
    // Pull work in now (Factory page): implement runs for intake tickets, up to the free WIP slots.
    if (isReader()) return sendError(res, 403, "Pulling work into the factory needs full access; yours is read-only (Settings → Access).");
    const max = Number(body.max);
    return sendJson(res, await pullIntake(Number.isInteger(max) && max > 0 ? max : Infinity));
  }
  if (p === "/api/factory/retro") {
    // The retro for a ticket whose PRs merged: multirepo's retro skill, as a run.
    if (isReader()) return sendError(res, 403, "Starting a retro needs full access; yours is read-only (Settings → Access).");
    const ticket = factoryTicketParam(body.ticket);
    if (!ticket) return sendError(res, 400, "Invalid ticket id");
    const file = manifestFile(ticket);
    const m = file ? normalizeManifest(JSON.parse(fs.readFileSync(file, "utf-8"))) : null;
    if (!m) return sendError(res, 404, `${ticket} isn't in the factory.`);
    if (!m.prs.length || !m.prs.every((x) => x.state === "merged")) return sendError(res, 409, `${ticket}'s PRs haven't all merged yet.`);
    if (m.retro) return sendError(res, 409, `${ticket} already has a retro.`);
    const key = ticket.toLowerCase();
    const earlier = retroRuns.get(key);
    if (earlier && factoryRuns().some((r) => r.id === earlier && (r.status === "running" || r.status === "waiting"))) return sendError(res, 409, `${ticket}'s retro is already running (Activity).`);
    const run = launchRun({ prompt: `/multirepo:retro ${ticket}`, label: `Retro: ${ticket}` }, "factory");
    retroRuns.set(key, run.id);
    return sendJson(res, { run });
  }
  if (p === "/api/factory/rate") {
    // A person's verdict on one of the Approver's calls: what its override rate is made of.
    if (isReader()) return sendError(res, 403, "Rating the Approver needs full access; yours is read-only (Settings → Access).");
    const ticket = factoryTicketParam(body.ticket);
    if (!ticket) return sendError(res, 400, "Invalid ticket id");
    if (typeof body.assessmentAt !== "string") return sendError(res, 400, "Which assessment is missing.");
    await rateAssessment(ticket, body.assessmentAt, body.rating, person(user), typeof body.note === "string" ? body.note : null);
    live.refresh("factory");
    return sendJson(res, { ok: true });
  }
  if (p === "/api/factory/config") {
    // factory.json is the team's policy for agent work: full access only.
    if (isReader()) return sendError(res, 403, "Changing the factory needs full access; yours is read-only (Settings → Access).");
    const saved = saveFactoryConfig(body);
    live.refresh("factory");
    return sendJson(res, saved);
  }
  if (p === "/api/reviews/merge") {
    // Merges on GitHub as the person: only ever from their click (and confirm) on the Reviews page.
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    if (!["squash", "merge", "rebase"].includes(body.method)) return sendError(res, 400, "Unknown merge method");
    return sendJson(res, await reviews.merge(repo, number, body.method, String(body.sha ?? "")));
  }
  if (p === "/api/reviews/ask-change") {
    // "Ask agent to change this": the comment goes on the PR as the person, then a run makes the change on its branch.
    if (isReader()) return sendError(res, 403, "Asking an agent for a change needs full access; yours is read-only (Settings → Access).");
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    const text = String(body.body ?? "").trim();
    const line = Number(body.line);
    if (!text) return sendError(res, 400, "Say what to change.");
    if (typeof body.path !== "string" || !body.path || !Number.isInteger(line) || line < 1) return sendError(res, 400, "Which line is missing.");
    // Everything that could refuse comes before posting, so a refusal never leaves a comment without its run.
    // One writer per PR: an earlier change run for it that's still going, or a request in flight, refuses this one.
    const key = `${repo}#${number}`.toLowerCase();
    const earlier = changeRuns.get(key);
    const earlierRun = earlier ? factoryRuns().find((r) => r.id === earlier) : null;
    if (changing.has(key) || (earlierRun && (earlierRun.status === "running" || earlierRun.status === "waiting")))
      return sendError(res, 409, `An agent is already making a change on ${repo}#${number}: wait for it (Activity), then ask again.`);
    const agentId = deck.config().defaults.agent ?? "claude";
    const blocked = launchBlocker(agentId, agentId === "claude" ? deck.config().defaults.model : null);
    if (blocked) return sendError(res, 429, blocked);
    changing.add(key);
    try {
      const head = await reviews.head(repo, number);
      const same = (u: string) => u.replace(/\/+$/, "").toLowerCase();
      // A factory ticket's PR (any ticket, not only the newest): its work folder and ticket, so the change lands where the work is.
      const item = readManifests(undefined, Infinity).manifests.find((m) => m.prs.some((x) => same(x.url) === same(head.url)));
      if (item) {
        // Its own run may be pushing to the same branch right now: two agents on one branch collide.
        const going = factoryRuns().find((r) => r.implement && r.ticket && r.ticket.toLowerCase() === item.ticket.toLowerCase() && (r.status === "running" || r.status === "waiting"));
        if (going) return sendError(res, 409, `${item.ticket}'s implement run is still going on this branch: ask it there (Activity), or wait for it to finish.`);
      }
      const posted = await reviews.submit({ repo, number, event: "COMMENT", body: "", sha: String(body.sha ?? ""), comments: [{ path: body.path, line, body: text }] });
      // A line that isn't in the diff went into the review's text instead: the run is told so.
      const onLine = posted.comments === 1;
      let run = null, launchError = null;
      try {
        run = launchRun({
          prompt: askChangePrompt({ url: head.url, branch: head.branch, sha: String(body.sha), path: body.path, line, body: text, commentUrl: posted.url, onLine, workroot: item?.workroot ?? null, ticket: item?.ticket ?? null }),
          label: `Change on ${repo}#${number}`,
        }, "review");
      } catch (e) { launchError = (e as Error).message; }
      if (run) changeRuns.set(key, run.id);
      return sendJson(res, { posted, run, launchError });
    } finally { changing.delete(key); }
  }
  if (p === "/api/reviews/thread/reply" || p === "/api/reviews/thread/resolve") {
    // Replies to or resolves a review thread on GitHub as the person: only ever from their click on the Reviews page.
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    const threadId = threadIdParam(body.threadId);
    if (!threadId) return sendError(res, 400, "Invalid thread");
    if (p === "/api/reviews/thread/reply") return sendJson(res, await reviews.replyThread(repo, number, threadId, String(body.body ?? "")));
    if (typeof body.resolved !== "boolean") return sendError(res, 400, "Say whether to resolve or reopen it.");
    return sendJson(res, await reviews.resolveThread(repo, number, threadId, body.resolved));
  }
  if (p === "/api/reviews/submit") {
    // Posts to GitHub as the person: only ever from their click on the Reviews page.
    const repo = repoParam(body.repo);
    const number = numberParam(body.number);
    if (!repo || !number) return sendError(res, 400, "Invalid pull request");
    return sendJson(res, await reviews.submit({ repo, number, event: body.event, body: String(body.body ?? ""), sha: String(body.sha ?? ""), comments: Array.isArray(body.comments) ? body.comments : [] }));
  }
  if (p.startsWith("/api/meetings/")) {
    const what = p.slice("/api/meetings/".length);
    if (what === "connect") return sendMeetings(res, async (s) => { await s.connect(String(body.token ?? "")); return meetings.status(); });
    if (what === "disconnect") return sendMeetings(res, async (s) => { const { note } = await s.disconnect(); return { ...meetings.status(), ...(note ? { note } : {}) }; });
    if (what === "sign-in") {
      // Shaped like /api/connections/login: start → the page to open; finish → the address the browser ended on.
      if (body.action === "start") return sendMeetings(res, (s) => s.signInStart());
      if (body.action === "status") return sendMeetings(res, async (s) => s.signInStatus());
      if (body.action === "finish") return sendMeetings(res, (s) => s.signInFinish(String(body.url || "")));
      if (body.action === "cancel") return sendMeetings(res, async (s) => { s.signInCancel(); return { ok: true }; });
      return sendError(res, 400, "Unknown action");
    }
    if (what === "share-link" || what === "ask") {
      const id = meetingIdParam(body.id);
      if (!id) return sendError(res, 400, "Invalid meeting id");
      if (what === "share-link") return sendMeetings(res, async (s) => ({ url: await s.shareLink(id) }));
      // No full access needed: like a manual run (POST /api/runs has no reader gate). Not plan
      // mode, because it creates tickets after the answer; the prompt is the only thing keeping
      // it read-only until then.
      return sendMeetings(res, async (s) => ({ run: await meetingAsk(s, id, body) }), 201);
    }
    return sendError(res, 404, "Unknown meetings action");
  }
  if (p === "/api/dictation/install") {
    // The command is the server's (a pinned, hash-checked build on Windows; Homebrew on macOS), never the browser's.
    const cmd = whisperInstallCommand();
    if (!cmd) return sendError(res, 400, "There's no prebuilt whisper.cpp for this OS: build it (github.com/ggml-org/whisper.cpp) and put whisper-server on PATH.");
    return sendJson(res, await openTerminal(cmd, MAIN_WORKSPACE_PATH, "Setup: whisper.cpp"));
  }
  if (p === "/api/dictation/model") { whisper.downloadModel(); return sendJson(res, dictationView(), 202); }
  if (p === "/api/dictation/cancel") { whisper.cancelDownload(); return sendJson(res, dictationView()); }
  if (p === "/api/machine/install") return sendJson(res, await machine.install(String(body.id || ""))); // only the id crosses the wire
  // The People page's Google OAuth client file, kept in the ledger (people/google-login.ts).
  if (p === "/api/machine/google-client") return sendJson(res, { ok: true, ...saveGoogleClient(LEDGER_DIR, String(body.content || "")) });
  if (p.startsWith("/api/models/")) {
    const what = p.slice("/api/models/".length);
    const name = String(body.name || "");
    if (what === "pull") return sendJson(res, { pull: await models.pull(name) }, 202);
    if (what === "cancel") { models.cancel(name); return sendJson(res, { ok: true }); }
    if (what === "delete") { await models.remove(name); agentsNow().catch(() => {}); return sendJson(res, { ok: true }); }
    if (what === "prepare") { await models.prepare(name); agentsNow().catch(() => {}); return sendJson(res, { ok: true }); }
    if (what === "test") return sendJson(res, await models.test(String(body.id || "")));
    if (what === "start") { const r = await models.start(); agentsNow().catch(() => {}); return sendJson(res, r); }
    if (what === "routing") { await models.setExplorer(body.explorer ? String(body.explorer) : null); return sendJson(res, { ok: true }); }
    if (what === "token") { models.setToken(String(body.id || ""), String(body.token || "").trim()); agentsNow().catch(() => {}); return sendJson(res, { ok: true }); }
    if (what === "install-ollama") {
      // The command is the server's (for where Ollama runs: this OS or WSL), never the browser's.
      const cmd = await models.installCommand(!!body.update);
      if (!cmd) return sendError(res, 400, "Ollama runs somewhere else (a container or another machine): update it there. See https://ollama.com/download.");
      return sendJson(res, await openTerminal(cmd, MAIN_WORKSPACE_PATH, body.update ? "Update Ollama" : "Setup: Ollama"));
    }
    return sendError(res, 404, "Unknown models action");
  }
  if (p === "/api/repos/clone") {
    // Only names cross the wire; what to clone and from where is repos.json's.
    const names = Array.isArray(body.names) ? body.names.map(String) : null;
    const targets = cloneTargets(MAIN_WORKSPACE_PATH, names);
    if (!targets.length) return sendError(res, 400, "Nothing to clone: every repo in repos.json with a remote is already here.");
    if (launcher.jobs.some((j) => j.status === "running" && j.workspace === "main" && j.label.startsWith("Clone"))) {
      return sendError(res, 409, "A clone is already running.");
    }
    const main = { slug: "main", name: "Main Workspace", path: MAIN_WORKSPACE_PATH };
    const label = targets.length === 1 ? `Clone ${targets[0].name}` : `Clone ${targets.length} repos`;
    const job = launcher.job(main, label, async (step) => {
      // One failure doesn't stop the rest; the job fails at the end if any did.
      const failed: string[] = [];
      try {
        for (const r of targets) {
          try { await step(`Clone ${r.name} into ${r.relativePath}`, cloneStep(MAIN_WORKSPACE_PATH, r)); } catch { failed.push(r.name); }
        }
      } finally { onboarding.refresh(); }
      if (failed.length) throw new Error(`Couldn't clone ${failed.join(", ")}`);
    });
    const { _log, ...pub } = job;
    return sendJson(res, { job: pub }, 202);
  }
  if (p === "/api/snapshot/connect" || p === "/api/snapshot/disconnect") {
    const source = snapshotSource();
    if (!source) return sendError(res, 400, "repos.json has no snapshot source.");
    // A Confluence snapshot shares the Docs key, which Jira falls back to on the same site.
    let status;
    try { status = p.endsWith("/connect") ? await source.connect(body.key) : source.disconnect(); } finally { meetingLinks.clear(); }
    dropManifestCache();
    return sendJson(res, status);
  }
  if (p === "/api/snapshot/download") {
    const source = snapshotSource();
    if (!source) return sendError(res, 400, "repos.json has no snapshot source.");
    if (!source.status().connected) return sendError(res, 400, `Connect ${source.label} first.`);
    if (launcher.jobs.some((j) => j.status === "running" && j.workspace === "main" && j.label.startsWith("Download"))) {
      return sendError(res, 409, "A download is already running.");
    }
    const names = Array.isArray(body.names) ? body.names.map(String) : null;
    const targets = await downloadTargets(MAIN_WORKSPACE_PATH, source, names);
    if (!targets.length) return sendError(res, 400, "Nothing to download: every published repo here is up to date.");
    const main = { slug: "main", name: "Main Workspace", path: MAIN_WORKSPACE_PATH };
    const label = targets.length === 1 ? `Download ${targets[0].repo.name}` : `Download ${targets.length} repos`;
    const job = launcher.job(main, label, async (step) => {
      const failed: string[] = [];
      try {
        for (const t of targets) {
          try { await step(`Download ${t.repo.name} into ${t.repo.relativePath}`, downloadStep(MAIN_WORKSPACE_PATH, source, t)); } catch { failed.push(t.repo.name); }
        }
        // Someone downloading code instead of cloning it reads it: default them to the reader profile once
        // (the first reader role; if the team has roles, they're still asked which).
        if (!readProfile(LEDGER_DIR).chosen) {
          try { setRole(LEDGER_DIR, MAIN_WORKSPACE_PATH, { profile: "reader" }); } catch {}
        }
      } finally { onboarding.refresh(); }
      if (failed.length) throw new Error(`Couldn't download ${failed.join(", ")}`);
    });
    const { _log, ...pub } = job;
    return sendJson(res, { job: pub }, 202);
  }
  if (p === "/api/snapshot/plan") {
    const source = publishableSource();
    const plan = await planSnapshot(MAIN_WORKSPACE_PATH, { fetch: true, allowMissing: true });
    if (!plan.repos.length) return sendError(res, 400, `Nothing to publish from here: ${plan.skipped.map((s) => `${s.name} (${s.reason})`).join(", ") || "no repos in repos.json are included"}.`);
    pendingPlan = { id: crypto.randomBytes(6).toString("hex"), at: Date.now(), plan };
    const out: PublishPlanResponse = { planId: pendingPlan.id, label: source.label, ...plan };
    return sendJson(res, out);
  }
  if (p === "/api/snapshot/publish") {
    const source = publishableSource();
    // Only what was shown and confirmed goes up; a stale or unknown plan has to be looked at again.
    if (!pendingPlan || pendingPlan.id !== String(body.planId || "") || Date.now() - pendingPlan.at > PLAN_TTL_MS) {
      return sendError(res, 409, "That publish plan has expired; open Publish now again to see what would be uploaded.");
    }
    if (launcher.jobs.some((j) => j.status === "running" && j.workspace === "main" && j.label.startsWith("Publish"))) {
      return sendError(res, 409, "A publish is already running.");
    }
    const { plan } = pendingPlan;
    pendingPlan = null;
    const main = { slug: "main", name: "Main Workspace", path: MAIN_WORKSPACE_PATH };
    const job = launcher.job(main, `Publish ${plan.repos.length} repo${plan.repos.length === 1 ? "" : "s"} to ${source.label}`, async (step, note) => {
      const out = fs.mkdtempSync(path.join(os.tmpdir(), "aos-publish-"));
      try {
        let manifest!: Manifest;
        await step("Build the archives", async (log) => { manifest = await buildSnapshot(MAIN_WORKSPACE_PATH, out, { plan, log, installer: { name: workspaceConfig().name, sourceLabel: source.label, roles: installerRoles(workspaceConfig()) } }); });
        if (plan.skipped.length) {
          await step("Keep what's published for skipped repos", async (log) => {
            let previous: Manifest | null = null, files: SnapshotFile[] = [];
            try { ({ manifest: previous, files } = await fetchManifest(source, JSON.stringify(readRepos(MAIN_WORKSPACE_PATH).snapshot), true)); } catch (e) { log(`no earlier publish to keep from (${e.message})`); }
            const kept = carryOver(manifest, previous, files, plan.skipped.map((s) => s.name));
            writeManifest(out, manifest);
            log(kept.length ? `kept the published copy of ${kept.join(", ")}` : "nothing earlier to keep");
            for (const s of plan.skipped) if (!kept.includes(s.name)) note(`${s.name} isn't in this publish (${s.reason}) and had no earlier copy.`);
          });
        }
        await step(`Upload to ${source.label}`, (log) => publishSnapshot(source, out, manifest, log));
      } finally {
        fs.rmSync(out, { recursive: true, force: true });
        dropManifestCache();
      }
    });
    const { _log, ...pub } = job;
    return sendJson(res, { job: pub }, 202);
  }
  if (p === "/api/profile") {
    // { access: full | read | default } is their own access, over the role's default.
    if ("access" in body) {
      const access = parseAccess(body.access);
      if (access === undefined) return sendError(res, 400, 'access is "full", "read" or "default".');
      const refused = refuseAccessChange(ACCESS_LOCK, access);
      if (refused) return sendError(res, 403, refused);
      try { setAccess(LEDGER_DIR, MAIN_WORKSPACE_PATH, access); }
      catch (e) { return sendError(res, 400, e.message); }
      onboarding.refresh();
      return sendJson(res, profileInfo());
    }
    // { role } picks a role; { profile } (older installers) takes the first role on that profile.
    const pick = typeof body.role === "string" ? { role: body.role }
      : body.profile === "reader" || body.profile === "developer" ? { profile: body.profile as "reader" | "developer" } : null;
    if (!pick) return sendError(res, 400, 'Send { role: "<id>" } (one of workspace.json roles).');
    // A bare profile would replace an assigned access (setRole clears it); a role keeps it.
    if (ACCESS_LOCK && "profile" in pick) return sendError(res, 403, ACCESS_LOCKED);
    const refused = refuseRoleChange(ROLE_LOCK, pick);
    if (refused) return sendError(res, 403, refused);
    try { setRole(LEDGER_DIR, MAIN_WORKSPACE_PATH, pick); }
    catch (e) { return sendError(res, 400, e.message); }
    onboarding.refresh();
    return sendJson(res, profileInfo());
  }
  // The Get started page (onboarding.ts). Each answers with the page (OnboardingResponse); the secret is never sent back.
  if (p === "/api/onboarding/tick") return sendJson(res, await onboarding.tick(body.id, body.done !== false));
  if (p === "/api/onboarding/dismiss") return sendJson(res, await onboarding.dismiss(body.dismissed !== false));
  if (p === "/api/onboarding/atlassian-secret") return sendJson(res, await onboarding.saveSecret(body.secret));
  if (p === "/api/docs/preview") return sendJson(res, { url: await docSites.preview(String(body.site || "")) });
  if (p === "/api/docs/external/connect") {
    const { provider } = externalDocs(body.site);
    // Jira falls back to the same site's Confluence key (issues/jira.ts _credWithSource).
    try { await provider.connect(String(body.key || "")); } catch (e) { return sendError(res, 400, e.message); } finally { meetingLinks.clear(); }
    return sendJson(res, await externalDocsStatus(body.site));
  }
  if (p.startsWith("/api/knowledge/")) {
    const what = p.slice("/api/knowledge/".length);
    const done = (out: unknown) => { search.invalidate(); return sendJson(res, out); };
    if (what === "save") return done(await knowledge.save(body.source, body.rel, body.text, body.etag));
    if (what === "delete") { await knowledge.remove(body.source, body.rel, body.etag); return done({ ok: true }); }
    if (what === "rename") return done(await knowledge.rename(body.source, body.from, body.to, body.etag));
    if (what === "reviewed") return done(await knowledge.markReviewed(body.source, body.rel));
    if (what === "sync") { await knowledge.sync(String(body.source || ""), true); return done(knowledge.storeStatus(body.source)); }
    if (what === "connect") return done(await knowledge.connect(body.source, String(body.key || "")));
    if (what === "disconnect") return done(knowledge.disconnect(body.source));
    if (what === "claude-access") return sendJson(res, knowledge.setClaudeAccess(body.source, body.on !== false));
    if (what === "setup") { saveTools(body); return done(knowledgeSetup()); }
    if (what === "store-source") { addStoreSource(body); return done(knowledgeSetup()); }
    return sendError(res, 404, "Unknown knowledge action");
  }
  if (p === "/api/docs/external/disconnect") {
    try { externalDocs(body.site).provider.disconnect(); } finally { meetingLinks.clear(); }
    return sendJson(res, await externalDocsStatus(body.site));
  }
  if (p === "/api/people/action") return sendJson(res, await people.act(body));
  // { file: "roles" } commits workspace.json (the Roles section); otherwise people.json.
  if (p === "/api/people/commit") return sendJson(res, body.file === "roles" ? await people.commitRoles() : await people.commitRoster());
  if (p === "/api/people/roles") return sendJson(res, people.editRoles(body));
  if (p === "/api/links/save") return sendJson(res, saveLink(MAIN_WORKSPACE_PATH, body));
  if (p === "/api/links/delete") return sendJson(res, deleteLink(MAIN_WORKSPACE_PATH, body));
  if (p === "/api/connections/login") {
    // In the page, no terminal (mcp-login.ts): start → a URL to open; finish → the address the browser ended on (hosted).
    const name = listedName(body.name);
    if (body.action === "start" && !PTY_SIGN_IN) {
      // Windows (always local): no `script` for a pseudo-terminal, so a terminal window it is; the page re-checks on focus.
      const terminal = await openTerminal(`claude mcp login '${name.replace(/'/g, "''")}'`, MAIN_WORKSPACE_PATH, `Sign in: ${name.slice(0, 60)}`);
      return sendJson(res, { url: "", callback: null, terminal });
    }
    if (body.action === "start") return sendJson(res, await mcpLogin.start(name));
    if (body.action === "status") return sendJson(res, mcpLogin.status(name));
    if (body.action === "finish") {
      try { return sendJson(res, await mcpLogin.finish(name, String(body.url || ""))); } catch (e) { return sendError(res, 400, e.message); }
    }
    if (body.action === "cancel") { mcpLogin.cancel(name); return sendJson(res, { ok: true }); }
    return sendError(res, 400, "Unknown action");
  }
  if (p.startsWith("/api/connections/agent/")) {
    // Copilot's and Codex's own MCP servers (agents/mcp.ts).
    const agent = otherAgent(body.agent);
    const what = p.slice("/api/connections/agent/".length);
    const terminal = async (args: string[], title: string) => {
      if (HOSTED) throw httpError(400, NOT_HOSTED);
      const command = terminalCommand(agent, args);
      const r = await openTerminal(command, MAIN_WORKSPACE_PATH, title);
      return sendJson(res, { terminal: { opened: r.opened, command }, ...(await agentConnections(agent)) });
    };
    const add = async (name: string, config: any) => {
      if (needsTerminal(agent, config)) return terminal(addArgs(agent, name, config), `Add ${name} to ${agentOf(agent).label}`);
      await addAgentServer(agent, name, config, MAIN_WORKSPACE_PATH);
      return sendJson(res, await agentConnections(agent));
    };
    if (what === "add") return add(String(body.name || "").trim(), checkConfig(body.config));
    if (what === "copy") {
      const src = (await claudeServersToCopy(MAIN_WORKSPACE_PATH)).find((s) => s.name === String(body.name || ""));
      if (!src) throw httpError(404, `Claude has no server ${String(body.name || "")} to copy.`);
      if (src.config.type !== "stdio" && src.config.url && (await signInSupport(src.config.url)) === "no") {
        throw httpError(400, `${src.name}'s sign-in only accepts apps registered with it in advance (such as claude.ai), so ${agentOf(agent).label} can't connect to it.`);
      }
      return add(agentServerName(src.name), src.config);
    }
    if (what === "remove") { await removeAgentServer(agent, String(body.name || ""), MAIN_WORKSPACE_PATH); return sendJson(res, await agentConnections(agent)); }
    if (what === "login") {
      if (agent !== "codex") throw httpError(400, "Copilot signs in to a server when it first uses it.");
      return terminal(["mcp", "login", String(body.name || "")], `Sign in: ${String(body.name || "").slice(0, 40)}`);
    }
    return sendError(res, 404, "Unknown action");
  }
  if (p === "/api/connections/logout") return sendJson(res, await connections.logout(body.name));
  if (p === "/api/connections/remove") return sendJson(res, await connections.remove(body.name));
  if (p === "/api/connections/add") return sendJson(res, await connections.add(body));
  if (p === "/api/connections/approve") return sendJson(res, await connections.approve(body.name));
  if (p === "/api/connections/allow") return sendJson(res, connections.allow(body.name, body.on !== false));
  if (p === "/api/memory/delete") {
    const out = memory.remove(String(body.file || ""));
    search.invalidate();
    return sendJson(res, out);
  }
  if (p === "/api/memory/prune-index") {
    const out = memory.pruneIndex();
    search.invalidate();
    return sendJson(res, out);
  }
  if (p === "/api/apps/action") {
    const ws = workspaceBySlug(body.workspace);
    if (!ws) return sendError(res, 400, `Unknown workspace ${body.workspace}`);
    let job;
    switch (body.action) {
      case "start": job = body.stack ? launcher.startStack(ws, body.stack) : launcher.startApp(ws, body.app); break;
      case "stop": job = body.stack ? launcher.stopStack(ws, body.stack) : launcher.stopApp(ws, body.app); break;
      case "restart": job = launcher.restartApp(ws, body.app); break;
      case "stop-all": job = launcher.stopWorkspace(ws); break;
      case "setup": job = launcher.setupWorkspace(ws); break;
      default: return sendError(res, 400, `Unknown action ${body.action}`);
    }
    const { _log, ...pub } = job;
    return sendJson(res, { job: pub }, 202);
  }
  return sendError(res, 404, "Not found");
}

const server = http.createServer(async (req, res) => {
  // For a container platform's liveness/readiness probe, which sends no Host, secret or login.
  if (req.method === "GET" && req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("ok");
  }
  let user: string | null = null;
  if (HOSTED) {
    const verdict = checkHostedRequest(HOSTED, req.headers);
    if (verdict.ok === false) {
      res.writeHead(verdict.status, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end(verdict.message);
    }
    user = verdict.user;
  } else {
    if (!ALLOWED_HOSTS.has(String(req.headers.host || "").toLowerCase())) {
      res.writeHead(421);
      return res.end("Misdirected request");
    }
    // A browser POST from another site carries its Origin; only our own is allowed,
    // except the hosted dashboard fetching a run it was sent (Send to hosted).
    const origin = req.headers.origin;
    if (origin && origin === hostedUrl() && /^\/api\/handoff\/(bundle|confirm)(\?|$)/.test(req.url || "")) {
      try { return await handleHandoffCors(req, res, new URL(req.url || "/", `http://localhost:${DASHBOARD_PORT}`), origin); }
      catch (e) { if (!res.headersSent) sendError(res, 400, e.message || String(e)); else res.end(); return; }
    }
    if (origin && !originAllowed(origin)) {
      res.writeHead(403);
      return res.end("Cross-origin request refused");
    }
  }
  const url = new URL(req.url || "/", `http://localhost:${DASHBOARD_PORT}`);
  try {
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url, user);
    if (url.pathname.startsWith("/screenshots/")) return serveScreenshot(req, res);
    if (url.pathname.startsWith("/ds/") && serveBrand(res, url.pathname)) return;
    if (url.pathname === "/manifest.webmanifest") return serveManifest(res);
    return serveApp(res, url.pathname);
  } catch (e) {
    const status = e && e.status ? e.status : 400;
    if (!res.headersSent) sendError(res, status, e.message || String(e));
    else res.end();
  }
});

server.listen(DASHBOARD_PORT, HOSTED ? HOSTED.bind : "127.0.0.1", () => {
  if (HOSTED) {
    console.log(`Hosted dashboard listening on ${HOSTED.bind}:${DASHBOARD_PORT}, opened at ${HOSTED.publicOrigin}${HOSTED.owner ? ` by ${HOSTED.owner}` : ""}`);
    writePodStatus(VERSION);
  } else console.log(`Workspace dashboard running at http://localhost:${DASHBOARD_PORT}`);
});

// workspace.json dashboard.legacyRedirects: old tools' ports that now answer with a
// redirect, so their bookmarks land on the matching dashboard page. Each is
// { port, routes: { "/old": "/new" }, prefixes: { "/old/": "/new" }, fallback }.
// Best effort: skipped if the port is taken. Local only: a hosted container has no old tools.
for (const r of HOSTED ? [] : workspaceConfig().dashboard.legacyRedirects) {
  const legacy = http.createServer((req, res) => {
    const p = new URL(req.url || "/", "http://x").pathname.replace(/\/+$/, "") || "/";
    const prefix = Object.keys(r.prefixes || {}).find((k) => p.startsWith(k));
    const to = (r.routes || {})[p] || (prefix ? r.prefixes![prefix] : null) || r.fallback || "/";
    res.writeHead(301, { Location: `http://localhost:${DASHBOARD_PORT}${to}` });
    res.end();
  });
  legacy.on("error", () => {});
  legacy.listen(Number(r.port), "127.0.0.1");
}

// Leave nothing behind: kill running turns when the server stops.
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    for (const id of runs.live.keys()) runs.cancel(id);
    remoteLink?.stop();
    claudeLogin.cancel();
    githubLogin.cancel();
    mcpLogin.cancelAll();
    // A pending meeting-tool sign-in holds its callback port: let it go.
    try { meetings.current?.source.signInCancel(); } catch {}
    setTimeout(() => process.exit(0), 300);
  });
}
