// inbox.ts: items from elsewhere in the dashboard (the Factory's notices) join the ledger's and the code host's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Inbox } from "../src/inbox.ts";

test("extra items join the Inbox, ranked with the rest; a failing source leaves the rest alone", async () => {
  const runs = { list: () => [] };
  const notice = { kind: "factory-gate-waiting", severity: "action", title: "ENG-1 waits for a person at the plan gate.", detail: "Factory · ENG-1", at: "2026-10-27T10:00:00Z", route: "/factory", query: { view: "tickets", ticket: "ENG-1" } };
  const inbox = new Inbox(runs, () => [notice]);
  inbox.cache = { items: [{ kind: "my-pr", severity: "info", title: "pr", detail: "", at: "2026-10-27T11:00:00Z" }], ciHealth: [], errors: [], host: "none", fetchedAt: Date.now() };
  const out = await inbox.get(false);
  assert.deepEqual(out.items.map((i: any) => i.kind), ["factory-gate-waiting", "my-pr"]);
  const broken = new Inbox(runs, () => { throw new Error("no"); });
  broken.cache = inbox.cache;
  assert.deepEqual((await broken.get(false)).items.map((i: any) => i.kind), ["my-pr"]);
});

test("PR searches go one at a time: a rate-limited one is tried once more, then the rest aren't sent and say so", async () => {
  const { RATE_LIMITED } = await import("../src/inbox.ts");
  const sent: string[][] = [];
  const slept: number[] = [];
  let inFlight = 0, most = 0;
  const gh = async (args: string[]) => {
    sent.push(args);
    inFlight++; most = Math.max(most, inFlight);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (args.includes("--author=@me")) throw new Error(RATE_LIMITED);
      return [];
    } finally { inFlight--; }
  };
  const inbox = new Inbox({ list: () => [] }, () => [], { gh, sleep: async (ms: number) => { slept.push(ms); } });
  const out = await inbox._github([], "main");
  assert.equal(most, 1);
  assert.equal(sent.filter((a) => a.includes("--author=@me")).length, 2, "tried once more");
  assert.equal(slept.length, 1, "after a pause");
  assert.ok(!sent.some((a) => a.includes("--review-requested=@me")), "the next search isn't sent");
  assert.deepEqual(out.errors, [`my PRs: ${RATE_LIMITED}`, `review requests: ${RATE_LIMITED}`]);
});

test("get(false, true) waits for a refresh that's running instead of answering from the stale cache", async () => {
  const inbox = new Inbox({ list: () => [] });
  inbox.cache = { items: [{ kind: "my-pr", severity: "info", title: "old", detail: "", at: "" }], ciHealth: [], errors: [], host: "none", fetchedAt: Date.now() };
  let done!: () => void;
  inbox.inflight = new Promise<void>((r) => { done = r; }).then(() => {
    inbox.cache = { ...inbox.cache, items: [{ kind: "my-pr", severity: "info", title: "new", detail: "", at: "" }] };
    inbox.inflight = null;
  });
  const waiting = inbox.get(false, true);
  assert.deepEqual((await inbox.get(false)).items.map((i: any) => i.title), ["old"], "without wait: the cache as it is");
  done();
  assert.deepEqual((await waiting).items.map((i: any) => i.title), ["new"]);
});
