import type { BotView, RoutineView, RunMeta } from '../../../../shared/api';
import { NO_BOT } from './run-status';

/** One row of the Channels panel: All, Me, then each bot. */
export interface Channel {
  /** '' (All), NO_BOT (Me) or a bot's id: the ?bot= value it sets. */
  id: string;
  name: string;
  bot: BotView | null;
  /** Runs waiting for your answer in it. */
  waiting: number;
  /** One of its runs is working now. */
  running: boolean;
}

/**
 * The channels and their counts. A bot shows even with no runs yet (you can message it from here);
 * a deleted bot's runs still count under All, and under its id if the URL asks for it.
 */
export function channelsFor(runs: readonly RunMeta[], bots: readonly BotView[], needsAnswer: (r: RunMeta) => boolean): Channel[] {
  const tally = (pick: (r: RunMeta) => boolean) => {
    const mine = runs.filter(pick);
    return { waiting: mine.filter(needsAnswer).length, running: mine.some((r) => r.status === 'running') };
  };
  return [
    { id: '', name: 'All', bot: null, ...tally(() => true) },
    { id: NO_BOT, name: 'Me', bot: null, ...tally((r) => !r.botId) },
    ...bots.map((b) => ({ id: b.id, name: b.name, bot: b, ...tally((r) => r.botId === b.id) })),
  ];
}

/** A bot's next scheduled run: the soonest enabled routine for it, or null. */
export function nextScheduleOf(botId: string, routines: readonly RoutineView[]): RoutineView | null {
  let next: RoutineView | null = null;
  for (const r of routines) {
    if (r.bot !== botId || !r.enabled || !r.nextAt) continue;
    if (!next || r.nextAt < next.nextAt!) next = r;
  }
  return next;
}
