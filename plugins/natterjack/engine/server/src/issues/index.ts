/**
 * Issue trackers. The Issues page, Explain/Implement, search and the run
 * ticket strip all go through one IssueTracker, chosen by workspace.json
 * `issues.kind`. Adding a tracker = one file here implementing IssueTracker,
 * registered in ADAPTERS. The dashboard reads the tracker's API directly with the
 * viewer's own key (no Claude usage spent on refreshes); Claude runs that need
 * the tracker (Implement, a morning brief) use its MCP connector instead.
 *
 * Normalized shapes (shared/api.ts): Issue for lists, IssueDetail for one issue.
 * `team` is whatever the tracker groups by (Linear team, Jira project, GitHub
 * repo); `state` is the workflow column the board shows.
 */

import type { AtlassianAuth } from "../atlassian-auth.ts";
import { workspaceConfig, type IssuesConfig } from "../config.ts";
import type { TrackerActivity } from "./activity.ts";
import { GitHubTracker } from "./github.ts";
import { JiraTracker } from "./jira.ts";
import { LinearTracker } from "./linear.ts";

/** source "signin": the person's Connect to Atlassian sign-in (Jira). */
export interface TrackerStatus { connected: boolean; source: "env" | "file" | "cli" | "signin" | null; viewer: string | null }

/** How the Issues page asks for a key when the tracker isn't connected (null: no key needed). */
export interface ConnectHelp {
  title: string;
  /** Markdown, one list item each. */
  steps: string[];
  placeholder: string;
  /** false: nothing to paste (e.g. the gh CLI's own login); the card shows only the steps. */
  needsKey: boolean;
  /** 'email-token': the key is an email and an API token, asked for in two fields and sent as "email:token". */
  keyFields?: "email-token";
  /** "atlassian": Connect to Atlassian is offered as well (when the workspace has the app set up). */
  signIn?: "atlassian";
}

/** query: this person's own extra filter in the tracker's language (Jira JQL, GitHub search), if it has one. */
/**
 * What to list: `assigned` narrows it to the signed-in person's issues ("me"), or theirs and
 * unassigned ones ("me-or-none"); `labels` to ones with any of them; `open` to unfinished ones
 * (by the tracker's own idea of finished). All asked of the tracker itself (the Factory's intake),
 * so its result cap applies to what's eligible.
 */
export interface IssueFilter { teams: string[]; states: string[]; query?: string; assigned?: "me" | "me-or-none"; labels?: string[]; open?: boolean }

/** How the Issues page asks for a personal board query; null = the tracker has no query language. */
export interface QueryHelp { label: string; placeholder: string; help: string }

export interface IssueTracker {
  kind: string;
  /** The last successful issues() result (search indexes it). */
  cache: { issues: any[] } | null;
  status(): TrackerStatus;
  connectHelp(): ConnectHelp | null;
  connect(key: string): Promise<TrackerStatus>;
  disconnect(): TrackerStatus;
  issues(filter: IssueFilter, force?: boolean): Promise<{ connected: boolean; issues: any[]; fetchedAt?: number; error?: string | null }>;
  issue(id: string): Promise<any>;
  /** A browser URL for an issue id (when the API didn't give one). */
  issueUrl(id: string): string | null;
  /**
   * The issue link with an "{id}" placeholder, for the page to build links from (the boot payload's
   * urlTemplate). Leave it out, or return null, when links can't be built by substituting an id.
   */
  issueUrlTemplate?(): string | null;
  queryHelp(): QueryHelp | null;
  /**
   * The team name issues carry for a configured one (deck.json issues.teams / implementTeams), or
   * null when no team goes by that name (the board says so). Leave it out when the names are the
   * tracker's own and can't be checked without asking it.
   */
  teamName?(team: string): string | null;
  /**
   * Issues whose description holds one of `markers` (exact, as a whole token), by marker: one text
   * search, then the exact check. An empty map when it isn't connected; rejects when the search
   * fails (so the caller doesn't cache a failure as "no tickets"). Sets `truncated` when a search
   * hit its result cap (LINKED_LIMIT), so issues may be missing.
   */
  linkedIssues?(markers: string[]): Promise<LinkedIssues>;
  /**
   * Claims an issue for the signed-in person: assigns it to them unless someone else has it, then
   * reads it back. { ok: true } only when it's theirs after. The Factory's intake claims a ticket
   * before starting on it, so dashboards on several machines never take the same one: the tracker
   * is the one place they all see.
   */
  claim?(id: string): Promise<{ ok: boolean; why?: string }>;
  /**
   * The viewer's own, for the Standup page: the issues they changed since `since` (an ISO time;
   * moved, closed, commented on, created) and the open ones assigned to them. Leave it out when
   * the tracker can't say: the page then leaves the tracker out. Rejects when the tracker fails.
   */
  activity?(since: string): Promise<TrackerActivity>;
  /**
   * The issues a query in the tracker's own language finds (JQL for Jira), most recently updated
   * first, up to `limit`: what a bot's Jira trigger watches. `truncated` when there were more.
   * Rejects when it isn't connected or the query fails. Leave it out when the tracker has no
   * query language.
   */
  search?(query: string, limit: number): Promise<{ issues: FoundIssue[]; truncated: boolean }>;
}

/** An issue a search found, with when it last changed (the tracker's own timestamp, compared as text). */
export interface FoundIssue { key: string; title: string; state: string; updated: string; url: string }

/** An issue found by a marker in its description. key is the board's id for it. */
export interface LinkedIssue { key: string; url: string; title: string; state: string }

/** linkedIssues' answer: issues by marker, and whether a search hit its cap (some may be missing). */
export type LinkedIssues = Map<string, LinkedIssue[]> & { truncated?: boolean };

export type { AssignedIssue, IssueChange, TrackerActivity } from "./activity.ts";

/** No tracker configured: the Issues page explains how to set one up. */
class NoTracker implements IssueTracker {
  kind = "none";
  cache = null;
  status(): TrackerStatus { return { connected: false, source: null, viewer: null }; }
  connectHelp() { return null; }
  async connect(): Promise<TrackerStatus> { throw new Error("No issue tracker is configured (workspace.json issues.kind)."); }
  disconnect() { return this.status(); }
  async issues() { return { connected: false, issues: [] }; }
  async issue(id: string): Promise<any> { throw new Error(`No issue tracker is configured, so ${id} can't be looked up.`); }
  issueUrl() { return null; }
  queryHelp() { return null; }
}

type Factory = (cfg: IssuesConfig, ledgerDir: string, atlassian: () => AtlassianAuth | null) => IssueTracker;
const ADAPTERS: Record<string, Factory> = {
  linear: (cfg, ledgerDir) => new LinearTracker(ledgerDir, cfg),
  jira: (cfg, ledgerDir, atlassian) => new JiraTracker(ledgerDir, cfg, atlassian),
  github: (cfg) => new GitHubTracker(cfg),
};

export function supportedTrackers() { return Object.keys(ADAPTERS); }

/**
 * The configured tracker. Re-reads workspace.json each call and keeps one
 * instance per kind+settings, so switching trackers applies without a restart.
 */
export class Trackers {
  ledgerDir: string;
  current: { sig: string; tracker: IssueTracker } | null = null;
  /** The workspace's Connect to Atlassian (Jira reads with it when the person has signed in). */
  atlassian: () => AtlassianAuth | null;

  constructor(ledgerDir: string, atlassian: () => AtlassianAuth | null = () => null) {
    this.ledgerDir = ledgerDir;
    this.atlassian = atlassian;
  }

  /** Start afresh (a new or dropped sign-in: the cached board and viewer were read with the old one). */
  reset() { this.current = null; }

  get(): IssueTracker {
    const cfg = workspaceConfig().issues;
    const sig = JSON.stringify(cfg);
    if (this.current && this.current.sig === sig) return this.current.tracker;
    const make = ADAPTERS[cfg.kind];
    const tracker = make ? make(cfg, this.ledgerDir, this.atlassian) : new NoTracker();
    this.current = { sig, tracker };
    return tracker;
  }

  config(): IssuesConfig & { configured: boolean; supported: boolean } {
    const cfg = workspaceConfig().issues;
    return { ...cfg, configured: cfg.kind !== "none", supported: !!ADAPTERS[cfg.kind] };
  }
}
