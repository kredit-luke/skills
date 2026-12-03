/**
 * "Needs you" inbox — things waiting on a human, pulled from the code host and
 * from the run ledger. Code host = workspace.json codeHost: kind "github" uses
 * the gh CLI (already authenticated); ciRepos ("owner/name") get a CI dot for
 * ciBranch. Other kinds (or "none") show only the ledger items.
 *
 * GitHub results are cached for INBOX_TTL_MS; gh is slow and rate-limited.
 */

import { execFile } from "node:child_process";
import { workspaceConfig } from "./config.ts";

const INBOX_TTL_MS = 2 * 60 * 1000;
const MAX_PR_DETAIL_LOOKUPS = 15;

/** Runs gh and parses its JSON output (the Reviews page shares it). */
export function gh(args: string[]): Promise<any> {
  return ghText(args).then((out) => JSON.parse(out || "null"));
}

/** What a gh call says when GitHub's rate limit (hourly or secondary) turned it away. */
export const RATE_LIMITED = "GitHub's rate limit turned this away; try again in a minute or two";

/** GitHub's rate-limit answer, in whatever words gh passes on. */
export function isRateLimited(message: string): boolean {
  return message.includes(RATE_LIMITED) || /secondary rate limit|rate limit exceeded/i.test(message);
}

/** The pause before a rate-limited search is tried once more. */
export const RATE_LIMIT_RETRY_MS = 5000;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * gh searches sent one at a time (await each). GitHub's secondary rate limit turns away bursts of
 * searches: a rate-limited one is tried once more after a pause; if it's still turned away (or
 * `limited` says the limit is already on) the rest aren't sent, since each one sent while limited
 * keeps the limit on longer, and `state.skipped` names them. Other failures go to `errors`.
 */
export function searchesInTurn(run: (args: string[]) => Promise<any>, sleep: (ms: number) => Promise<void> = pause, limited = false) {
  const state = { limited, skipped: [] as string[] };
  const search = async (what: string, args: string[], errors: string[]): Promise<any> => {
    if (state.limited) { state.skipped.push(what); return null; }
    try {
      return await run(args).catch(async (e) => {
        if (!isRateLimited(e.message)) throw e;
        await sleep(RATE_LIMIT_RETRY_MS);
        return run(args);
      });
    } catch (e: any) {
      if (isRateLimited(e.message)) { state.limited = true; state.skipped.push(what); } else errors.push(`${what}: ${e.message}`);
      return null;
    }
  };
  return { state, search };
}

/** Runs gh and returns its output as text. A rate-limited call fails with RATE_LIMITED, not GitHub's paragraph. */
export function ghText(args: string[], maxBuffer = 4 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("gh", args, { timeout: 20000, windowsHide: true, maxBuffer }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message).trim().split("\n")[0];
        return reject(new Error(isRateLimited(msg) ? RATE_LIMITED : msg));
      }
      resolve(stdout);
    });
  });
}

/** Runs gh with `input` on stdin (e.g. `gh api ... --input -`) and parses its JSON output. */
export function ghWithInput(args: string[], input: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = execFile("gh", args, { timeout: 30000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        // gh api prints GitHub's error body on stdout; its message says what was wrong.
        let msg = "";
        try { const b = JSON.parse(stdout); msg = [b.message, ...(Array.isArray(b.errors) ? b.errors.map((e: any) => (typeof e === "string" ? e : e.message)) : [])].filter(Boolean).join(": "); } catch {}
        return reject(new Error(msg || (stderr || err.message).trim().split("\n")[0]));
      }
      try { resolve(JSON.parse(stdout || "null")); } catch { resolve(null); }
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}

export function rollupState(checks): "none" | "failing" | "pending" | "passing" {
  if (!Array.isArray(checks) || checks.length === 0) return "none";
  let pending = false;
  for (const c of checks) {
    const conclusion = (c.conclusion || c.state || "").toUpperCase();
    const status = (c.status || "").toUpperCase();
    if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(conclusion)) return "failing";
    if (status && status !== "COMPLETED") pending = true;
    if (conclusion === "PENDING" || conclusion === "EXPECTED") pending = true;
  }
  return pending ? "pending" : "passing";
}

class Inbox {
  runs: any;
  cache: any;
  inflight: any;

  /** More items from elsewhere in the dashboard (the Factory's notices), read on each get. */
  extra: () => any[];
  io: { gh: (args: string[]) => Promise<any>; sleep: (ms: number) => Promise<void> };

  constructor(runs, extra: () => any[] = () => [], io: Partial<Inbox["io"]> = {}) {
    this.runs = runs;
    this.extra = extra;
    this.io = { gh, sleep: pause, ...io };
    this.cache = null;
    this.inflight = null;
  }

  async _github(ciRepos, ciBranch) {
    const items = [];
    const errors = [];

    const gh = this.io.gh;
    const turn = searchesInTurn((args) => gh(["search", "prs", ...args]), this.io.sleep);
    const mine = (await turn.search("my PRs", ["--author=@me", "--state=open", "--limit", "30", "--json", "number,title,repository,url,updatedAt,isDraft"], errors)) || [];
    const reviews = (await turn.search("review requests", ["--review-requested=@me", "--state=open", "--limit", "30", "--json", "number,title,repository,url,updatedAt,author"], errors)) || [];
    // "<search>: <RATE_LIMITED>" for each one the limit kept from being read (the Standup page reads these).
    for (const what of turn.state.skipped) errors.push(`${what}: ${RATE_LIMITED}`);

    for (const pr of reviews || []) {
      items.push({
        kind: "review-requested",
        severity: "action",
        title: pr.title,
        detail: `${pr.repository.nameWithOwner}#${pr.number} by ${pr.author ? pr.author.login : "?"}`,
        url: pr.url,
        at: pr.updatedAt,
      });
    }

    // Not while limited: these calls would keep the limit on.
    const details = await Promise.all(
      (turn.state.limited ? [] : mine).slice(0, MAX_PR_DETAIL_LOOKUPS).map((pr) =>
        gh(["pr", "view", String(pr.number), "--repo", pr.repository.nameWithOwner, "--json", "reviewDecision,mergeable,statusCheckRollup"])
          .then((d) => ({ pr, d }))
          .catch(() => ({ pr, d: null }))
      )
    );
    for (const { pr, d } of details) {
      const checks = d ? rollupState(d.statusCheckRollup) : "unknown";
      const decision = d ? d.reviewDecision : "";
      let kind = "my-pr";
      let severity = "info";
      let state = pr.isDraft ? "draft" : "waiting on review";
      if (checks === "failing") { kind = "pr-failing"; severity = "alert"; state = "checks failing"; }
      else if (decision === "CHANGES_REQUESTED") { severity = "action"; state = "changes requested"; }
      else if (d && d.mergeable === "CONFLICTING") { severity = "action"; state = "merge conflict"; }
      else if (decision === "APPROVED" && checks !== "pending") { kind = "pr-ready"; severity = "action"; state = "approved, ready to merge"; }
      else if (checks === "pending") { state = "checks running"; }
      items.push({
        kind,
        severity,
        title: pr.title,
        detail: `${pr.repository.nameWithOwner}#${pr.number} · ${state}`,
        url: pr.url,
        at: pr.updatedAt,
      });
    }

    const ci = await Promise.all(
      ciRepos.map((repo) =>
        gh(["run", "list", "--repo", repo, "--branch", ciBranch, "--limit", "1", "--json", "conclusion,status,workflowName,url,displayTitle,updatedAt"])
          .then((runs) => ({ repo, run: runs && runs[0] }))
          .catch((e) => { errors.push(`${repo} CI: ${e.message}`); return { repo, run: null }; })
      )
    );
    const ciHealth = ci.map(({ repo, run }) => ({
      repo,
      state: !run ? "unknown" : run.status !== "completed" ? "running" : run.conclusion === "success" ? "passing" : "failing",
      url: run ? run.url : `https://github.com/${repo}/actions`,
      title: run ? run.displayTitle : null,
      at: run ? run.updatedAt : null,
    }));
    for (const h of ciHealth) {
      if (h.state === "failing") {
        items.push({ kind: "main-ci-failing", severity: "alert", title: `main is red: ${h.repo.split("/")[1]}`, detail: h.title || "", url: h.url, at: h.at });
      }
    }

    return { items, ciHealth, errors };
  }

  _ledgerItems() {
    const cutoff = Date.now() - 72 * 3600 * 1000;
    const items = [];
    for (const r of this.runs.list()) {
      const at = r.endedAt || r.startedAt;
      // A question waits for you however old it is.
      if (r.status === "waiting") {
        const q = (r.question && r.question[0]) || null;
        items.push({ kind: "run-waiting", severity: "action", title: `Claude is asking: ${r.label}`, detail: q ? q.question.slice(0, 160) : "Needs your answer", runId: r.id, at });
        continue;
      }
      // A watch (PRs, a loop, a check) is listed while it runs, however old the run is.
      const w = r.watch;
      if (w && !w.endedAt) {
        const what = w.kind === "every" ? "Loop" : w.kind === "check" ? "Check" : "PR watch";
        const title = w.kind === "every" ? `Looping every ${w.everyMinutes} min`
          : w.kind === "check" ? `Watching a command: ${r.label}`
          : `Watching ${w.prs.map((p) => `${p.repo.split("/").pop()}#${p.number}`).join(", ")}`;
        if (w.kind === "check" && w.approval === "pending") {
          items.push({ kind: "run-watch-approve", severity: "action", title: `Approve a check: ${r.label}`, detail: String(w.command || "").slice(0, 160), runId: r.id, at: w.startedAt });
        } else {
          items.push(w.error
            ? { kind: "run-watch-error", severity: "action", title: `${what} can't check: ${r.label}`, detail: w.error.slice(0, 160), runId: r.id, at: w.lastCheckAt || at }
            : { kind: "run-watching", severity: "info", title, detail: w.lastChange ? `Last: ${w.lastChange.slice(0, 140)}` : `${r.label} · every ${w.everyMinutes} min`, runId: r.id, at: w.lastChangeAt || w.startedAt });
        }
      }
      if (Date.parse(r.startedAt) < cutoff || r.verdict) continue;
      if (["failed", "interrupted"].includes(r.status)) {
        items.push({ kind: "run-failed", severity: "alert", title: `Run ${r.status}: ${r.label}`, detail: (r.error || "").split("\n")[0].slice(0, 160), runId: r.id, at });
      } else if (r.warning && r.status === "succeeded") {
        items.push({ kind: "run-warning", severity: "action", title: `Background work stopped: ${r.label}`, detail: r.warning.slice(0, 160), runId: r.id, at });
      }
    }
    return items;
  }

  /** `wait`: when a refresh is due or running, wait for it rather than answering from the stale cache. */
  async get(force = false, wait = false) {
    const host = workspaceConfig().codeHost;
    const fresh = this.cache && this.cache.host === host.kind && Date.now() - this.cache.fetchedAt < INBOX_TTL_MS;
    if (!fresh || force) {
      if (!this.inflight) {
        const load = host.kind === "github"
          ? this._github(host.ciRepos, host.ciBranch)
          : Promise.resolve({ items: [], ciHealth: [], errors: host.kind === "none" ? [] : [`Code host "${host.kind}" isn't supported by the inbox yet (github is).`] });
        this.inflight = load
          .then((g) => { this.cache = { ...g, host: host.kind, fetchedAt: Date.now() }; })
          .catch((e) => { this.cache = { items: [], ciHealth: [], errors: [e.message], host: host.kind, fetchedAt: Date.now() }; })
          .finally(() => { this.inflight = null; });
      }
      // Serve stale data immediately when we have it; block only on the first load.
      if (!this.cache || force) await this.inflight;
    }
    if (wait && this.inflight) await this.inflight;
    const rank = { alert: 0, action: 1, info: 2 };
    let extra: any[] = [];
    try { extra = this.extra(); } catch {}
    const items = [...this._ledgerItems(), ...extra, ...this.cache.items].sort(
      (a, b) => rank[a.severity] - rank[b.severity] || (b.at || "").localeCompare(a.at || "")
    );
    return { items, ciHealth: this.cache.ciHealth, errors: this.cache.errors, fetchedAt: this.cache.fetchedAt };
  }
}

export { Inbox };
