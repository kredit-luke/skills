import type { RunMeta } from '../../../../shared/api';

export const REVIEW_WINDOW_MS = 24 * 60 * 60 * 1000;

/** A run from a terminal session (trigger terminal, terminal:auto, terminal:moved) with no turn from here yet (as the server's terminalOnlyRun). */
const terminalOnly = (r: { trigger?: string | null; turns?: number }) => String(r.trigger || '').startsWith('terminal') && (r.turns ?? 1) <= 1;
/** The id of the routine that started a run (trigger "routine:<id>"), or null. */
export const routineOf = (r: { trigger?: string | null }): string | null => {
  const t = String(r.trigger || '');
  return t.startsWith('routine:') ? t.slice('routine:'.length) : null;
};
/** The Activity page's "Started by" value for runs no routine started (routine ids never start with `_`). */
export const MANUAL_RUNS = '_manual';
/** The Activity page's "Me" channel (?bot=_me): runs no bot did. Bot ids never start with `_`. */
export const NO_BOT = '_me';
/**
 * The Activity page's History filters. `routine`: a routine's id (only its runs), MANUAL_RUNS (no
 * routine's runs) or empty (all). `bot`: a bot's id (only its runs: messages and schedules) or NO_BOT (runs no bot did). `autonomous`: only autonomous runs (RunMeta.autonomous). `q`: every whitespace-separated term must appear in the run's
 * title or ticket, case-insensitively.
 */
export const filterRuns = <T extends { trigger?: string | null; botId?: string | null; label?: string | null; implementingTicket?: string | null; autonomous?: boolean }>(
  runs: T[], { routine = '', bot = '', q = '', autonomous = false }: { routine?: string; bot?: string; q?: string; autonomous?: boolean },
): T[] => {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return runs.filter((r) => {
    if (autonomous && !r.autonomous) return false;
    if (bot === NO_BOT ? r.botId : bot && r.botId !== bot) return false;
    const from = routineOf(r);
    if (routine === MANUAL_RUNS ? from : routine && from !== routine) return false;
    if (!terms.length) return true;
    const text = `${r.label || ''} ${r.implementingTicket || ''}`.toLowerCase();
    return terms.every((t) => text.includes(t));
  });
};
/** A routine run that finished fine: it ran on a schedule, so it needs no rating (a failed one still does). */
const routineDone = (r: { trigger?: string | null; status: string }) => !!routineOf(r) && r.status === 'succeeded';
/** A run with a watch still on: it's still being worked on (it wakes when something changes). */
export const watching = (r: Pick<RunMeta, 'watch'>): boolean => !!r.watch && !r.watch.endedAt;
/**
 * Finished fine in the last day and not rated yet: it may still be waiting on you (e.g. "test this
 * and tell me"). Never a run mirrored from a linked computer (RunMeta.remote): it's rated there.
 * Never an autonomous run (RunMeta.autonomous): nobody is meant to come back to it; what needs a
 * person shows on its ticket or PR, or as a question it was flagged for.
 */
export function toReview(r: Pick<RunMeta, 'status' | 'verdict' | 'endedAt' | 'remote'> & Partial<Pick<RunMeta, 'trigger' | 'turns' | 'autonomous'>>, now = Date.now()): boolean {
  if (r.remote) return false;
  if (r.autonomous) return false;
  // A session from a terminal (opened or moved here) is yours already: only a turn run from here is up for review.
  if (terminalOnly(r)) return false;
  if (routineDone(r)) return false;
  return r.status === 'succeeded' && !r.verdict && !!r.endedAt && now - Date.parse(r.endedAt) < REVIEW_WINDOW_MS;
}

/** Finished and not rated yet. Never a mirrored run (RunMeta.remote): it's rated on the computer, as in toReview. */
export function unrated(r: Pick<RunMeta, 'status' | 'verdict' | 'remote'> & Partial<Pick<RunMeta, 'trigger' | 'turns'>>): boolean {
  if (r.remote) return false;
  if (terminalOnly(r)) return false; // as in toReview
  if (routineDone(r)) return false;
  return r.status !== 'running' && r.status !== 'waiting' && !r.verdict;
}

/**
 * Waiting for an answer you can give here: a local run, or a mirrored run whose computer has
 * Remote control on. `linkEnabled` is the link's live state (DataService.remoteLinks) when known;
 * otherwise the run's own `remote.enabled`. The "Needs answer" chip, Focus and the Activity
 * waiting pill all use this, through DataService.needsAnswer.
 */
export function needsAnswer(r: Pick<RunMeta, 'status' | 'remote'>, linkEnabled?: boolean): boolean {
  if (r.status !== 'waiting') return false;
  return !r.remote || (linkEnabled ?? r.remote.enabled);
}

/** Status label + badge class, so colour never carries meaning alone (§13). */
export function runStatus(r: Pick<RunMeta, 'status' | 'warning'> & Partial<Pick<RunMeta, 'handedOffTo'>>): { label: string; cls: string; dot: string } {
  if (r.status === 'handedOff' && r.handedOffTo === 'hosted') return { label: 'Moved to hosted', cls: 'navy', dot: 'handedOff' };
  switch (r.status) {
    case 'running': return { label: 'Running', cls: 'live', dot: 'running' };
    case 'waiting': return { label: 'Needs your answer', cls: 'amber', dot: 'waiting' };
    case 'succeeded': return r.warning ? { label: 'Background work stopped', cls: 'amber', dot: 'warning' } : { label: 'Done', cls: 'ok', dot: 'succeeded' };
    case 'failed': return { label: 'Failed', cls: 'bad', dot: 'failed' };
    case 'cancelled': return { label: 'Cancelled', cls: 'amber', dot: 'cancelled' };
    case 'interrupted': return { label: 'Interrupted', cls: 'amber', dot: 'interrupted' };
    case 'handedOff': return { label: 'In terminal', cls: 'navy', dot: 'handedOff' };
    default: return { label: String(r.status), cls: '', dot: '' };
  }
}

/** One line under a run's title in a short list: its question while it waits on you, its error if it failed, else how it ended. */
export function runSnippet(r: Pick<RunMeta, 'status' | 'question' | 'error' | 'resultText'>): string {
  const text = r.status === 'waiting' ? r.question?.[0]?.question : r.status === 'failed' ? r.error : r.resultText;
  return (text || '').replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);
}
