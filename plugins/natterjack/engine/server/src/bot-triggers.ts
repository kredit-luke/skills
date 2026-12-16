/**
 * Bots' Jira triggers (Bot.jira): every few minutes, run each bot's JQL and start a run of the
 * bot when an issue joins the results or one in them changes (its `updated` time moved). The
 * first search after the JQL is set or changed, or the trigger is turned on, only records what's
 * there: a new trigger doesn't fire for everything that already matches. An issue that leaves
 * the results starts nothing (it's usually one you dealt with).
 *
 * The runs it starts are automatic (no person started them), so a <<ROUTINE>> block in them is
 * only a proposal. While its last run is still working or waiting on you, changes are held, and
 * reported in one run once it's done.
 *
 * On for your own bots; a team bot's is off on each dashboard until that person turns it on, so
 * merging a team bot doesn't start runs on everyone's machine. State is in
 * .claude/ledger/bot-triggers.json.
 */

import fs from "node:fs";
import type { Bot, BotJiraWatch } from "../../shared/api.ts";
import { writeAtomic } from "./atomic-write.ts";
import type { FoundIssue } from "./issues/index.ts";

/** How many issues a search reads: the most recently updated ones. */
export const JIRA_TRIGGER_LIMIT = 50;
/** How often the poller looks for bots that are due. */
const TICK_MS = 60_000;
/** A check a little early still counts (ticks drift). */
const SLACK_MS = 5_000;

interface TriggerState {
  /** The JQL `seen` was read with: a different one starts over. Absent until the first search. */
  jql?: string;
  /** Each issue's `updated` at the last search, by key. */
  seen: Record<string, string>;
  /** Turned on or off here; absent = the default (on for yours, off for the team's). */
  on?: boolean;
  checkedAt: string | null;
  error: string | null;
  count: number | null;
  lastRunId: string | null;
  firedAt: string | null;
}

export interface TriggerBot { bot: Bot; source: "team" | "personal"; problem: string | null }

export interface JiraTriggerOptions {
  bots: () => TriggerBot[];
  /** The tracker's search (rejects when Jira isn't connected or the JQL is wrong). */
  search: (jql: string, limit: number) => Promise<{ issues: FoundIssue[]; truncated: boolean }>;
  /** Start a run of the bot with this prompt; returns its id. Throws to say why it couldn't. */
  fire: (bot: Bot, prompt: string) => string;
  /** Why a run can't take more yet ("still working"), or null when it's done. */
  busy: (runId: string) => string | null;
  now?: () => number;
}

/** The run's prompt: what's new and what changed, with links. */
export function jiraTriggerPrompt(bot: Bot, added: FoundIssue[], changed: FoundIssue[], truncated: boolean): string {
  const line = (i: FoundIssue) => `- ${i.key}: ${i.title || "(no summary)"}${i.state ? ` [${i.state}]` : ""}${i.url ? ` ${i.url}` : ""}`;
  return [
    `[Jira trigger] Your Jira search found ${[added.length ? `${added.length} new` : "", changed.length ? `${changed.length} changed` : ""].filter(Boolean).join(" and ")} issue${added.length + changed.length === 1 ? "" : "s"}.`,
    `Search: ${bot.jira!.jql}`,
    added.length ? `New in the results:\n${added.map(line).join("\n")}` : "",
    changed.length ? `Changed since the last check:\n${changed.map(line).join("\n")}` : "",
    truncated ? `Only the ${JIRA_TRIGGER_LIMIT} most recently updated issues were read.` : "",
    "Look at these and do what your instructions say.",
  ].filter(Boolean).join("\n\n");
}

export class JiraTriggers {
  file: string;
  opts: JiraTriggerOptions;
  private state: Record<string, TriggerState>;
  private ticking = false;
  /** Each bot's latest check: an older one still in flight (a save's check racing a tick's) drops its result. */
  private seq = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(file: string, opts: JiraTriggerOptions) {
    this.file = file;
    this.opts = opts;
    let raw: any = {};
    try { raw = JSON.parse(fs.readFileSync(file, "utf-8")); } catch { /* none yet */ }
    this.state = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }

  private now() { return (this.opts.now || Date.now)(); }
  private save() { writeAtomic(this.file, JSON.stringify(this.state, null, 2) + "\n"); }
  private st(id: string): TriggerState {
    return (this.state[id] ||= { seen: {}, checkedAt: null, error: null, count: null, lastRunId: null, firedAt: null });
  }

  isOn(b: TriggerBot): boolean {
    if (!b.bot.jira) return false;
    return this.state[b.bot.id]?.on ?? b.source === "personal";
  }

  /** Turn a bot's trigger on or off here. Turning it on starts afresh (no run for what changed while it was off). */
  setOn(id: string, on: boolean) {
    this.st(id).on = on;
    this.forget(id);
  }

  /**
   * Drop a bot's baseline (its search was removed, or turned off or on), keeping whether it's on
   * here: the next search starts afresh. A check still in flight for it doesn't write back.
   */
  forget(id: string) {
    const st = this.state[id];
    this.seq.set(id, (this.seq.get(id) || 0) + 1);
    if (!st) return;
    delete st.jql;
    st.seen = {};
    st.error = null;
    st.count = null;
    this.save();
  }

  /** The Bots page's view of a bot's trigger, or null when it has none. */
  view(b: TriggerBot): BotJiraWatch | null {
    if (!b.bot.jira) return null;
    const st = this.state[b.bot.id];
    return { on: this.isOn(b), checkedAt: st?.checkedAt ?? null, error: st?.error ?? null, count: st?.count ?? null, lastRunId: st?.lastRunId ?? null, firedAt: st?.firedAt ?? null };
  }

  start() {
    this.timer = setInterval(() => { void this.safeTick(); }, TICK_MS);
    this.timer.unref();
    setTimeout(() => { void this.safeTick(); }, 15_000).unref();
  }

  /** What the timers run: a failure (the ledger can't be written) is logged, never an unhandled rejection. */
  safeTick(): Promise<void> {
    return this.tick().catch((e) => console.error(`Bot Jira triggers: ${(e as Error).message || e}`));
  }

  stop() { if (this.timer) clearInterval(this.timer); }

  /** Check every bot that's on and due. One at a time; a tick still going skips the next. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const all = this.opts.bots();
      // A deleted bot's state goes with it.
      const ids = new Set(all.map((b) => b.bot.id));
      let pruned = false;
      for (const id of Object.keys(this.state)) if (!ids.has(id)) { delete this.state[id]; pruned = true; }
      if (pruned) this.save();
      // A bot whose search was taken out (a save, or an edited team file): re-adding it starts afresh.
      for (const b of all) if (!b.bot.jira && this.state[b.bot.id]?.jql !== undefined) this.forget(b.bot.id);
      for (const b of all) {
        if (b.problem || !this.isOn(b)) continue;
        const st = this.state[b.bot.id];
        const last = st?.checkedAt ? Date.parse(st.checkedAt) : 0;
        if (this.now() - last + SLACK_MS < b.bot.jira!.everyMinutes * 60_000) continue;
        await this.check(b.bot);
      }
    } finally {
      this.ticking = false;
    }
  }

  /** Run one bot's search now, and start a run if something's new or changed. */
  async check(bot: Bot): Promise<void> {
    const jql = bot.jira!.jql;
    const mine = (this.seq.get(bot.id) || 0) + 1;
    this.seq.set(bot.id, mine);
    // A newer check (or a forget) started meanwhile, or the bot's search is no longer this one: this result is stale.
    const stale = () => this.seq.get(bot.id) !== mine || this.opts.bots().find((b) => b.bot.id === bot.id)?.bot.jira?.jql !== jql;
    let res: { issues: FoundIssue[]; truncated: boolean };
    try {
      res = await this.opts.search(jql, JIRA_TRIGGER_LIMIT);
    } catch (e) {
      if (stale()) return;
      const st = this.st(bot.id);
      st.checkedAt = new Date(this.now()).toISOString();
      st.error = (e as Error).message || String(e);
      this.save();
      return;
    }
    if (stale()) return;
    const st = this.st(bot.id);
    st.checkedAt = new Date(this.now()).toISOString();
    st.error = null;
    st.count = res.issues.length;
    const seen = Object.fromEntries(res.issues.map((i) => [i.key, i.updated]));
    if (st.jql !== jql) {
      // A new search (or turned back on): this is the baseline.
      st.jql = jql;
      st.seen = seen;
      this.save();
      return;
    }
    const added = res.issues.filter((i) => !(i.key in st.seen));
    const changed = res.issues.filter((i) => i.key in st.seen && st.seen[i.key] !== i.updated);
    if (!added.length && !changed.length) {
      st.seen = seen; // issues that left the results are forgotten
      this.save();
      return;
    }
    // Its last run isn't done: keep the old baseline, so these changes are reported once it is.
    if (st.lastRunId && this.opts.busy(st.lastRunId)) { this.save(); return; }
    try {
      st.lastRunId = this.opts.fire(bot, jiraTriggerPrompt(bot, added, changed, res.truncated));
      st.firedAt = st.checkedAt;
      st.seen = seen;
    } catch (e) {
      // Not started (limits, budget…): the same changes are tried again next time.
      st.error = `Couldn't start a run: ${(e as Error).message || e}`;
    }
    this.save();
  }
}
