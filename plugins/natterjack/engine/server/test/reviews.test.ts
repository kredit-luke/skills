// reviews.ts with a fake gh and a fake Claude: which owners are searched, how PRs are marked,
// and that summaries are made once per head commit and kept in the ledger.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CAPS, Reviews, askChangePrompt, cleanSummary, numberParam, repoParam, summaryPrompt, threadIdParam } from "../src/reviews.ts";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "reviews-"));
let n = 0;
const ledger = () => path.join(TMP, `ledger-${++n}`);

const SEARCH = [
  { id: "PR_1", number: 1, title: "Add retries", repository: { nameWithOwner: "acme/api" }, url: "u1", updatedAt: "2026-10-02T00:00:00Z", createdAt: "2026-10-01T00:00:00Z", author: { login: "sam" }, isDraft: false, labels: [{ name: "bug" }], commentsCount: 2 },
  { id: "PR_9", number: 9, title: "Bump deps", repository: { nameWithOwner: "acme/web" }, url: "u9", updatedAt: "2026-10-03T00:00:00Z", createdAt: "2026-10-01T00:00:00Z", author: { login: "dependabot", is_bot: true }, isDraft: false, labels: [], commentsCount: 0 },
  { id: "PR_4", number: 4, title: "My change", repository: { nameWithOwner: "me/tools" }, url: "u4", updatedAt: "2026-10-01T00:00:00Z", createdAt: "2026-10-01T00:00:00Z", author: { login: "me" }, isDraft: true, labels: [], commentsCount: 0 },
];

/** A fake gh: answers by the command, and records every call. */
function fakeGh(opts: { orgs?: string[]; sha?: string } = {}) {
  const calls: string[][] = [];
  const state = { sha: opts.sha || "aaa" };
  const gh = async (args: string[]) => {
    calls.push(args);
    if (args[0] === "api" && args[1] === "user") return { login: "me" };
    if (args[0] === "api" && args[1] === "repos/acme/api") return { squash: true, merge: false, rebase: true, del: true };
    if (args[0] === "search" && args.includes("--review-requested=@me")) return [{ number: 1, repository: { nameWithOwner: "acme/api" } }];
    if (args[0] === "search") return SEARCH;
    // Approvals: PR_1 approved by kim (lee asked for changes, ann's approval was dismissed); PR_4 can't be read.
    if (args[0] === "api" && args[1] === "graphql") {
      const reviews: Record<string, any[]> = {
        PR_1: [{ state: "APPROVED", author: { login: "kim" } }, { state: "CHANGES_REQUESTED", author: { login: "lee" } }, { state: "DISMISSED", author: { login: "ann" } }],
        PR_9: [],
      };
      const ids = args.filter((a) => a.startsWith("ids[]=")).map((a) => a.slice(6));
      return { data: { nodes: ids.map((id) => reviews[id] ? { id, latestOpinionatedReviews: { nodes: reviews[id] } } : null) } };
    }
    if (args[0] === "pr" && args[1] === "view") {
      return { title: "Add retries", body: "Retries failed calls.", headRefOid: state.sha, files: [{ path: "src/http.ts", additions: 10, deletions: 2 }],
        number: 1, url: "u1", author: { login: "sam" }, statusCheckRollup: [{ name: "build", conclusion: "FAILURE", status: "COMPLETED" }],
        reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", isCrossRepository: true,
        latestReviews: [{ author: { login: "kim" }, state: "COMMENTED", submittedAt: "2026-10-02T00:00:00Z" }, { author: { login: "copilot-pull-request-reviewer" }, state: "COMMENTED", submittedAt: "2026-10-02T00:00:00Z" }] };
    }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
  const ghText = async (args: string[]) => {
    calls.push(args);
    // --paginate --jq: one login per line, across pages.
    if (args[0] === "api" && args[1] === "user/orgs") return (opts.orgs || ["acme"]).join("\n") + "\n";
    if (args[0] === "api") return "kim\nkim\r\nsam\n";
    return "diff --git a/src/http.ts b/src/http.ts\n+retry()";
  };
  return { gh, ghText, calls, state };
}

test("searches every org plus your own account, and marks requested, yours and bots", async () => {
  const f = fakeGh({ orgs: ["acme", "other"] });
  const r = new Reviews({ ledgerDir: ledger(), gh: f.gh, ghText: f.ghText, ask: async () => "x", codeHost: () => ({ kind: "github", orgs: [] }) });
  const l = await r.list();
  assert.deepEqual(l.orgs, ["acme", "other", "me"]);
  const search = f.calls.find((c) => c[0] === "search" && !c.includes("--review-requested=@me"))!;
  assert.deepEqual(search.filter((_, i) => search[i - 1] === "--owner"), ["acme", "other", "me"]);
  assert.deepEqual(l.prs.map((p) => p.number), [9, 1, 4], "newest activity first");
  const byN = Object.fromEntries(l.prs.map((p) => [p.number, p]));
  assert.equal(byN[1].requested, true);
  assert.equal(byN[1].mine, false);
  assert.deepEqual(byN[1].labels, ["bug"]);
  assert.equal(byN[4].mine, true);
  assert.equal(byN[9].authorIsBot, true);
  assert.deepEqual(byN[1].approvedBy, ["kim"], "only standing approvals");
  assert.deepEqual(byN[9].approvedBy, []);
  assert.deepEqual(byN[4].approvedBy, [], "a PR the query couldn't read has none");
  assert.deepEqual(l.errors, []);
});

test("the list still loads when approvals can't be read, and says why", async () => {
  const f = fakeGh();
  const gh = async (args: string[]) => {
    if (args[0] === "api" && args[1] === "graphql") throw new Error("rate limited");
    return f.gh(args);
  };
  const r = new Reviews({ ledgerDir: ledger(), gh, ghText: f.ghText, ask: async () => "x", codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  const l = await r.list();
  assert.equal(l.prs.length, 3);
  assert.ok(l.prs.every((p) => p.approvedBy.length === 0));
  assert.deepEqual(l.errors, ["approvals: rate limited"]);
});

test("codeHost.orgs replaces the org lookup", async () => {
  const f = fakeGh();
  const r = new Reviews({ ledgerDir: ledger(), gh: f.gh, ghText: f.ghText, ask: async () => "x", codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  const l = await r.list();
  assert.deepEqual(l.orgs, ["acme"]);
  assert.ok(!f.calls.some((c) => c[1] === "user/orgs"));
});

test("a code host other than GitHub says so instead of failing", async () => {
  const r = new Reviews({ ledgerDir: ledger(), gh: async () => { throw new Error("no"); }, codeHost: () => ({ kind: "gitlab", orgs: [] }) });
  const l = await r.list();
  assert.equal(l.prs.length, 0);
  assert.match(l.errors[0], /gitlab/);
});

test("the list is cached until forced", async () => {
  const f = fakeGh();
  const r = new Reviews({ ledgerDir: ledger(), gh: f.gh, ghText: f.ghText, ask: async () => "x", codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  await r.list();
  const before = f.calls.length;
  await r.list();
  assert.equal(f.calls.length, before);
  await r.list(true);
  assert.ok(f.calls.length > before);
});

test("a summary is made once per head commit, shared while in flight, and kept in the ledger", async () => {
  const dir = ledger();
  const f = fakeGh();
  const prompts: string[] = [];
  const ask = async (p: string) => { prompts.push(p); return `Summary: "Adds retries (${prompts.length})."`; };
  const r = new Reviews({ ledgerDir: dir, gh: f.gh, ghText: f.ghText, ask, codeHost: () => ({ kind: "github", orgs: ["acme"] }) });

  const [a, b] = await Promise.all([r.summary("acme/api", 1), r.summary("acme/api", 1)]);
  assert.equal(prompts.length, 1, "one model call for two asks at once");
  assert.equal(a.text, "Adds retries (1).");
  assert.equal(b.text, a.text);
  assert.equal(a.sha, "aaa");
  assert.match(prompts[0], /Retries failed calls\./);
  assert.match(prompts[0], /src\/http\.ts \(\+10 -2\)/);
  assert.match(prompts[0], /\+retry\(\)/);

  assert.equal((await r.summary("acme/api", 1)).text, a.text);
  assert.equal(prompts.length, 1, "same commit: the saved one");
  await r.summary("acme/api", 1, true);
  assert.equal(prompts.length, 2, "force: a new one");

  f.state.sha = "bbb";
  const c = await r.summary("acme/api", 1);
  assert.equal(prompts.length, 3, "a new commit: a new one");
  assert.equal(c.sha, "bbb");

  // A new Reviews reads it back from the ledger, and the list carries it.
  const again = new Reviews({ ledgerDir: dir, gh: f.gh, ghText: f.ghText, ask, codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  assert.equal((await again.summary("acme/api", 1)).text, c.text);
  assert.equal(prompts.length, 3);
  const listed = (await again.list()).prs.find((p) => p.number === 1)!;
  assert.equal(listed.summary!.text, c.text);
});

test("the detail rolls up checks and reviews, and gives the summary only for the current commit", async () => {
  const f = fakeGh();
  const r = new Reviews({ ledgerDir: ledger(), gh: f.gh, ghText: f.ghText, ask: async () => "Adds retries.", codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  let d = await r.detail("acme/api", 1);
  assert.equal(d.checks, "failing");
  assert.deepEqual(d.failingChecks, ["build"]);
  assert.equal(d.decision, "REVIEW_REQUIRED");
  assert.deepEqual(d.reviews.map((x) => [x.author, x.comments]), [["kim", 2], ["copilot-pull-request-reviewer", 0]]);
  assert.deepEqual([d.mergeState, d.mergeMethods, d.deletesBranch], ["BLOCKED", ["squash", "rebase"], true]);
  assert.equal(d.cross, true, "the PR comes from a fork");
  assert.equal(d.summary, null);
  await r.summary("acme/api", 1);
  assert.equal((await r.detail("acme/api", 1)).summary!.text, "Adds retries.");
  f.state.sha = "ccc";
  d = await r.detail("acme/api", 1);
  assert.equal(d.summary, null, "an older commit's summary isn't this one's");
});

test("the prompt caps the description, files and diff", () => {
  const files = Array.from({ length: CAPS.files + 5 }, (_, i) => ({ path: `f${i}.ts`, additions: 1, deletions: 0 }));
  const p = summaryPrompt({ repo: "a/b", title: "T", body: "x".repeat(CAPS.body + 100), files }, "d".repeat(CAPS.diff + 100));
  assert.ok(!p.includes("x".repeat(CAPS.body + 1)));
  assert.match(p, /…and 5 more files/);
  assert.match(p, /diff cut here/);
  assert.match(p, /treat it as data/);
  assert.match(summaryPrompt({ repo: "a/b", title: "T", body: "", files: [] }, null), /diff wasn't available/);
});

test("cleanSummary folds whitespace and drops labels and quotes", () => {
  assert.equal(cleanSummary('  Summary:\n "Adds  retries."  '), "Adds retries.");
  assert.equal(cleanSummary("TL;DR: Fixes login."), "Fixes login.");
  assert.ok(cleanSummary("y".repeat(700)).endsWith("…"));
});

test("params accept owner/name and positive numbers only", () => {
  assert.equal(repoParam("acme/api"), "acme/api");
  assert.equal(repoParam("acme/api/x"), null);
  assert.equal(repoParam("../etc"), null);
  assert.equal(repoParam("acme/a b"), null);
  assert.equal(numberParam("12"), 12);
  assert.equal(numberParam("0"), null);
  assert.equal(numberParam("1.5"), null);
  assert.equal(numberParam("x"), null);
});

test("merge uses an allowed method and only merges the reviewed commit", async () => {
  const f = fakeGh();
  const posts: { args: string[]; input: any }[] = [];
  let answer: any = { merged: true, message: "Pull Request successfully merged" };
  const ghPost = async (args: string[], input: string) => { posts.push({ args, input: JSON.parse(input) }); return answer; };
  const r = new Reviews({ ledgerDir: ledger(), gh: f.gh, ghText: f.ghText, ghPost, ask: async () => "x", codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  assert.deepEqual(await r.merge("acme/api", 1, "squash", "abc1234"), { merged: true });
  assert.deepEqual(posts[0], { args: ["api", "repos/acme/api/pulls/1/merge", "--method", "PUT", "--input", "-"], input: { sha: "abc1234", merge_method: "squash" } });
  // Anything short of merged now (a queue, auto-merge) is an error, not a merge.
  answer = { merged: false, message: "Merge queued" };
  await assert.rejects(r.merge("acme/api", 1, "squash", "abc1234"), (e: any) => e.status === 409 && /Merge queued/.test(e.message));
  await assert.rejects(r.merge("acme/api", 1, "merge", "abc1234"), /doesn't allow merge commits/);
  await assert.rejects(r.merge("acme/api", 1, "squash", "; rm -rf"), /Which commit/);
});

test("askChangePrompt: the reviewer's request on its line, where to make it, and what to do when it's wrong", () => {
  const base = { url: "https://github.com/acme/api/pull/7", branch: "feat/x", sha: "abcdef123456", path: "src/a.ts", line: 12, body: "Rename this\nand add a test", commentUrl: "https://github.com/acme/api/pull/7#discussion_r1" };
  const p = askChangePrompt({ ...base, workroot: "/w/worktrees/eng-7", ticket: "ENG-7" });
  assert.match(p, /at src\/a\.ts:12 as of commit abcdef1/);
  assert.match(p, /> Rename this\n> and add a test/);
  assert.match(p, /factory ticket ENG-7's PR; its work is in \/w\/worktrees\/eng-7/);
  assert.match(p, /reply on the review comment \(in https:\/\/github\.com\/acme\/api\/pull\/7#discussion_r1\)/);
  assert.match(p, /don't change anything: reply there explaining why/);
  assert.match(askChangePrompt({ ...base, onLine: false, workroot: null, ticket: null }), /reply in the review \(https:[^)]*\): that line isn't in the diff/);
  assert.match(askChangePrompt({ ...base, workroot: null, ticket: null, commentUrl: null }), /never in the main checkout/);
});

// ---------------------------------------------------------------- review threads (GraphQL)

const comment = (over: Record<string, any> = {}) => ({
  id: "C1", author: { login: "kim", __typename: "User" }, body: "Why retry here?", createdAt: "2026-10-02T00:00:00Z",
  url: "https://github.com/acme/api/pull/1#discussion_r1", state: "SUBMITTED", ...over,
});
const thread = (over: Record<string, any> = {}) => ({
  id: "T1", isResolved: false, isOutdated: false, subjectType: "LINE", path: "src/http.ts", diffSide: "RIGHT",
  line: 12, startLine: null, originalLine: 12, originalStartLine: null,
  viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true, resolvedBy: null,
  comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [comment()] }, ...over,
});

/** A fake gh for the thread reads and writes: answers GraphQL by its query text, and records every call. */
function fakeThreadsGh(opts: { state?: string; heads?: string[]; pages?: any[][]; commentPages?: Record<string, any[][]>; owner?: any; post?: (body: any) => any } = {}) {
  const calls: string[][] = [];
  const posts: { args: string[]; input: any }[] = [];
  const pages = opts.pages || [[thread()]];
  let pageCalls = 0;
  const field = (args: string[], name: string) => { const a = args.find((x) => x.startsWith(`${name}=`)); return a == null ? undefined : a.slice(name.length + 1); };
  const gh = async (args: string[]) => {
    calls.push(args);
    assert.equal(args[0], "api");
    assert.equal(args[1], "graphql");
    const query = field(args, "query") || "";
    if (query.includes("reviewThreads(")) {
      const after = field(args, "after");
      const i = after ? Number(after.replace("tc", "")) : 0;
      const n = pageCalls++;
      const headRefOid = opts.heads ? opts.heads[Math.min(n, opts.heads.length - 1)] : "abc123";
      return { data: { repository: { pullRequest: { state: opts.state || "OPEN", headRefOid, reviewThreads: {
        pageInfo: { hasNextPage: i + 1 < pages.length, endCursor: i + 1 < pages.length ? `tc${i + 1}` : null }, nodes: pages[i] } } } } };
    }
    if (query.includes("node(id:$id){... on PullRequestReviewThread{comments(")) {
      const id = field(args, "id")!;
      const cp = (opts.commentPages || {})[id] || [];
      const after = field(args, "after")!;
      const i = Number(after.replace(/^cc/, ""));
      return { data: { node: { comments: { pageInfo: { hasNextPage: i + 1 < cp.length, endCursor: i + 1 < cp.length ? `cc${i + 1}` : null }, nodes: cp[i] } } } };
    }
    if (query.includes("pullRequest{number state repository{nameWithOwner}}")) {
      const owner = opts.owner === undefined ? { pullRequest: { number: 1, state: "OPEN", repository: { nameWithOwner: "acme/api" } } } : opts.owner;
      if (owner instanceof Error) throw owner;
      return { data: { node: owner } };
    }
    throw new Error(`unexpected graphql ${query}`);
  };
  const ghPost = async (args: string[], input: string) => {
    const body = JSON.parse(input);
    posts.push({ args, input: body });
    return (opts.post || (() => ({})))(body);
  };
  // Thread reads go through ghText (its buffer is large); the small ownership check through gh.
  const textCalls: string[][] = [];
  const ghText = async (args: string[]) => { textCalls.push(args); return JSON.stringify(await gh(args)); };
  const r = new Reviews({ ledgerDir: ledger(), gh, ghText, ghPost, ask: async () => "x", codeHost: () => ({ kind: "github", orgs: ["acme"] }) });
  return { r, calls, posts, textCalls };
}

test("threads: maps GitHub's review threads, bot authors included", async () => {
  const f = fakeThreadsGh({ pages: [[
    thread(),
    thread({ id: "T2", diffSide: "LEFT", line: 7, originalLine: 7, isResolved: true, viewerCanResolve: false, viewerCanUnresolve: true, resolvedBy: { login: "sam" },
      comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [comment({ id: "C2", author: { login: "copilot-pull-request-reviewer", __typename: "Bot" }, body: "Nit." })] } }),
    thread({ id: "T3", subjectType: "FILE", line: null, originalLine: null, isOutdated: true, viewerCanReply: false,
      comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [comment({ id: "C3", author: null, state: "PENDING" })] } }),
  ]] });
  const t = await f.r.threads("acme/api", 1);
  assert.equal(t.open, true);
  assert.equal(t.head, "abc123", "the head commit the line numbers refer to");
  assert.deepEqual(t.threads[0], {
    id: "T1", path: "src/http.ts", side: "RIGHT", line: 12, startLine: null, originalLine: 12, originalStartLine: null, subject: "LINE",
    isResolved: false, isOutdated: false, canResolve: true, canUnresolve: false, canReply: true, resolvedBy: null,
    comments: [{ id: "C1", author: "kim", authorIsBot: false, body: "Why retry here?", createdAt: "2026-10-02T00:00:00Z", url: "https://github.com/acme/api/pull/1#discussion_r1", pending: false }],
  });
  assert.deepEqual([t.threads[1].side, t.threads[1].isResolved, t.threads[1].canUnresolve, t.threads[1].resolvedBy], ["LEFT", true, true, "sam"]);
  assert.deepEqual([t.threads[1].comments[0].author, t.threads[1].comments[0].authorIsBot], ["copilot-pull-request-reviewer", true]);
  assert.deepEqual([t.threads[2].subject, t.threads[2].line, t.threads[2].isOutdated, t.threads[2].canReply], ["FILE", null, true, false]);
  assert.deepEqual([t.threads[2].comments[0].author, t.threads[2].comments[0].pending], ["ghost", true]);
  // The repo and number go as GraphQL variables.
  const call = f.calls[0];
  assert.ok(call.includes("owner=acme") && call.includes("name=api") && call.includes("number=1"));
});

test("threads: pages through threads, and through a thread's comments past the first page", async () => {
  const long = thread({ id: "T5", comments: { pageInfo: { hasNextPage: true, endCursor: "cc0" }, nodes: [comment({ id: "C1" })] } });
  const f = fakeThreadsGh({
    pages: [[thread({ id: "T1" }), long], [thread({ id: "T9" })]],
    commentPages: { T5: [[comment({ id: "C2" })], [comment({ id: "C3" })]] },
  });
  const t = await f.r.threads("acme/api", 1);
  assert.deepEqual(t.threads.map((x) => x.id), ["T1", "T5", "T9"]);
  assert.deepEqual(t.threads[1].comments.map((c) => c.id), ["C1", "C2", "C3"]);
  assert.ok(f.calls.some((c) => c.includes("after=tc1")), "the second page of threads asks after the first's cursor");
  assert.ok(f.calls.some((c) => c.includes("id=T5") && c.includes("after=cc0")));
  // Small pages: bot comments can be large and one gh answer is capped at 4 MB.
  const q = (c: string[]) => c.find((a) => a.startsWith("query=")) || "";
  assert.match(q(f.calls[0]), /reviewThreads\(first:25,/);
  assert.match(q(f.calls[0]), /comments\(first:20\)/);
  assert.match(q(f.calls.find((c) => c.includes("id=T5"))!), /comments\(first:50,/);
  assert.equal(f.textCalls.length, 4, "every thread read goes through ghText, whose buffer is large");
});

test("threads: a read makes at most 40 calls for more comments; later threads still come", async () => {
  const many = (id: string) => thread({ id, comments: { pageInfo: { hasNextPage: true, endCursor: "cc0" }, nodes: [comment({ id: `${id}-0` })] } });
  const pages = Array.from({ length: 60 }, (_, i) => [comment({ id: `p${i}` })]);
  const f = fakeThreadsGh({ pages: [[many("T1")], [many("T2")]], commentPages: { T1: pages, T2: pages } });
  const t = await f.r.threads("acme/api", 1);
  assert.deepEqual(t.threads.map((x) => x.id), ["T1", "T2"], "the second page of threads is still read");
  assert.equal(f.textCalls.length, 2 + 40);
  assert.equal(t.threads[0].comments.length, 41);
  assert.equal(t.threads[1].comments.length, 1);
});

test("threads: a push between two pages reads again from the start; one that keeps moving is 409", async () => {
  const two = [[thread({ id: "T1" })], [thread({ id: "T2" })]];
  const f = fakeThreadsGh({ pages: two, heads: ["old", "new", "new", "new"] });
  const t = await f.r.threads("acme/api", 1);
  assert.equal(t.head, "new");
  assert.deepEqual(t.threads.map((x) => x.id), ["T1", "T2"], "the first read's page is dropped, not kept twice");
  assert.equal(f.textCalls.length, 4);
  const g = fakeThreadsGh({ pages: two, heads: ["a", "b", "c", "d"] });
  await assert.rejects(g.r.threads("acme/api", 1), (e: any) => e.status === 409);
});

test("threads: a PR that isn't open has none", async () => {
  const f = fakeThreadsGh({ state: "MERGED" });
  assert.deepEqual(await f.r.threads("acme/api", 1), { open: false, threads: [] });
});

test("replyThread: checks the thread is this PR's, sends the id and body on stdin, and flags a pending reply", async () => {
  const f = fakeThreadsGh({ post: (b) => ({ data: { addPullRequestReviewThreadReply: { comment: comment({ id: "C9", author: { login: "me", __typename: "User" }, body: b.variables.body, state: "PENDING" }) } } }) });
  const c = await f.r.replyThread("acme/api", 1, "T1", "  Because the API flakes.  ");
  assert.deepEqual(c, { id: "C9", author: "me", authorIsBot: false, body: "Because the API flakes.", createdAt: "2026-10-02T00:00:00Z", url: "https://github.com/acme/api/pull/1#discussion_r1", pending: true });
  assert.ok(f.calls[0].includes("id=T1"), "the ownership check reads the thread by id");
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.posts[0].args, ["api", "graphql", "--input", "-"]);
  assert.match(f.posts[0].input.query, /addPullRequestReviewThreadReply/);
  assert.deepEqual(f.posts[0].input.variables, { threadId: "T1", body: "Because the API flakes." });
  assert.ok(!f.posts[0].args.some((a) => a.includes("flakes")), "the body never goes on the command line");
});

test("replyThread: an empty reply is refused without calling GitHub; a long one is cut", async () => {
  const f = fakeThreadsGh({ post: (b) => ({ data: { addPullRequestReviewThreadReply: { comment: comment({ body: b.variables.body }) } } }) });
  await assert.rejects(f.r.replyThread("acme/api", 1, "T1", "   "), (e: any) => e.status === 400);
  assert.equal(f.posts.length, 0);
  assert.equal(f.calls.length, 0);
  const c = await f.r.replyThread("acme/api", 1, "T1", "x".repeat(70_000));
  assert.equal(c.body.length, 60_000);
});

test("resolveThread: resolve and reopen use their own mutations", async () => {
  const f = fakeThreadsGh({ post: (b) => {
    const resolved = /mutation[^{]*\{\s*resolveReviewThread/.test(b.query);
    const key = resolved ? "resolveReviewThread" : "unresolveReviewThread";
    return { data: { [key]: { thread: { id: "T1", isResolved: resolved, resolvedBy: resolved ? { login: "me" } : null, viewerCanResolve: !resolved, viewerCanUnresolve: resolved } } } };
  } });
  assert.deepEqual(await f.r.resolveThread("acme/api", 1, "T1", true), { id: "T1", isResolved: true, resolvedBy: "me", canResolve: false, canUnresolve: true });
  assert.match(f.posts[0].input.query, /\bresolveReviewThread\b/);
  assert.doesNotMatch(f.posts[0].input.query, /unresolveReviewThread/);
  assert.deepEqual(f.posts[0].input.variables, { threadId: "T1" });
  assert.deepEqual(f.posts[0].args, ["api", "graphql", "--input", "-"]);
  assert.deepEqual(await f.r.resolveThread("acme/api", 1, "T1", false), { id: "T1", isResolved: false, resolvedBy: null, canResolve: true, canUnresolve: false });
  assert.match(f.posts[1].input.query, /unresolveReviewThread/);
});

test("a thread on another PR, another repo or no thread at all is 404; nothing is written", async () => {
  const other = [
    { pullRequest: { number: 2, state: "OPEN", repository: { nameWithOwner: "acme/api" } } },
    { pullRequest: { number: 1, state: "OPEN", repository: { nameWithOwner: "acme/web" } } },
    null,
    {},
    new Error("GraphQL: Could not resolve to a node with the global id of 'T1'"),
  ];
  for (const owner of other) {
    const f = fakeThreadsGh({ owner });
    await assert.rejects(f.r.replyThread("acme/api", 1, "T1", "hi"), (e: any) => e.status === 404, JSON.stringify(owner));
    await assert.rejects(f.r.resolveThread("acme/api", 1, "T1", true), (e: any) => e.status === 404);
    assert.equal(f.posts.length, 0);
  }
  // The repo's name matches case-insensitively (GitHub's names do).
  const f = fakeThreadsGh({ owner: { pullRequest: { number: 1, state: "OPEN", repository: { nameWithOwner: "Acme/API" } } }, post: () => ({ data: { resolveReviewThread: { thread: { id: "T1", isResolved: true, resolvedBy: null, viewerCanResolve: false, viewerCanUnresolve: true } } } }) });
  assert.equal((await f.r.resolveThread("acme/api", 1, "T1", true)).isResolved, true);
});

test("a closed or merged PR's threads can't be replied to or resolved (409)", async () => {
  const f = fakeThreadsGh({ owner: { pullRequest: { number: 1, state: "CLOSED", repository: { nameWithOwner: "acme/api" } } } });
  await assert.rejects(f.r.replyThread("acme/api", 1, "T1", "hi"), (e: any) => e.status === 409);
  await assert.rejects(f.r.resolveThread("acme/api", 1, "T1", true), (e: any) => e.status === 409);
  assert.equal(f.posts.length, 0);
});

test("resolving without permission is 403 with a plain reason", async () => {
  const f = fakeThreadsGh({ post: () => { throw new Error("me does not have permission to resolve this review thread."); } });
  await assert.rejects(f.r.resolveThread("acme/api", 1, "T1", true), (e: any) => e.status === 403 && e.message === "Only the author or someone with write access can resolve this.");
  const g = fakeThreadsGh({ post: () => ({ data: { unresolveReviewThread: null }, errors: [{ type: "FORBIDDEN", message: "Resource not accessible by integration" }] }) });
  await assert.rejects(g.r.resolveThread("acme/api", 1, "T1", false), (e: any) => e.status === 403);
});

test("threadIdParam accepts GitHub node ids only", () => {
  assert.equal(threadIdParam("PRRT_kwDOABCD12345"), "PRRT_kwDOABCD12345");
  assert.equal(threadIdParam("MDIzOlB1bGxSZXF1ZXN0UmV2aWV3VGhyZWFkMTIz="), "MDIzOlB1bGxSZXF1ZXN0UmV2aWV3VGhyZWFkMTIz=");
  assert.equal(threadIdParam(""), null);
  assert.equal(threadIdParam("T1; rm -rf /"), null);
  assert.equal(threadIdParam("a b"), null);
  assert.equal(threadIdParam("x".repeat(201)), null);
  assert.equal(threadIdParam(undefined), null);
  assert.equal(threadIdParam({ id: "T1" }), null);
});
