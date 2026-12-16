import { describe, expect, it } from 'vitest';
import type { BotView, RoutineView, RunMeta } from '../../../../shared/api';
import { channelsFor, nextScheduleOf } from './channels';
import { NO_BOT } from './run-status';

const run = (id: string, status: string, botId?: string) => ({ id, status, botId } as unknown as RunMeta);
const bot = (id: string, name: string) => ({ id, name, color: '#123456' } as unknown as BotView);

describe('channelsFor', () => {
  const runs = [run('a', 'waiting', 'jira'), run('b', 'running', 'jira'), run('c', 'waiting'), run('d', 'succeeded', 'gone')];
  const waiting = (r: RunMeta) => r.status === 'waiting';
  const ch = channelsFor(runs, [bot('jira', 'Jira watch'), bot('quiet', 'Quiet')], waiting);

  it('All, Me, then every bot, in order', () => {
    expect(ch.map((c) => c.id)).toEqual(['', NO_BOT, 'jira', 'quiet']);
    expect(ch[2].bot?.name).toBe('Jira watch');
  });
  it('counts what waits on you and whether something is running', () => {
    expect(ch.map((c) => [c.waiting, c.running])).toEqual([[2, true], [1, false], [1, true], [0, false]]);
  });
});

describe('nextScheduleOf', () => {
  const r = (id: string, bot: string, nextAt: string | null, enabled = true) => ({ id, bot, nextAt, enabled } as unknown as RoutineView);
  it('the soonest enabled schedule of that bot', () => {
    const list = [r('late', 'jira', '2026-12-16T10:00:00Z'), r('off', 'jira', '2026-12-16T08:00:00Z', false), r('soon', 'jira', '2026-12-16T09:00:00Z'), r('other', 'x', '2026-12-16T07:00:00Z')];
    expect(nextScheduleOf('jira', list)?.id).toBe('soon');
    expect(nextScheduleOf('none', list)).toBeNull();
  });
});
