import { describe, expect, it } from 'vitest';
import type { BotView, DeckResponse } from '../../../../shared/api';
import { botMode, initialBot, isImplementPreset, tagBotId } from './launch-bot.util';

const deck = (issues: Partial<DeckResponse['issues']>) => ({ issues: { teams: [], states: [], implementPreset: 'implement', implementTeams: [], ...issues } }) as Pick<DeckResponse, 'issues'>;
const bot = (id: string, o: Partial<BotView> = {}): BotView => ({ id, name: id, color: '#6366f1', instructions: 'x', source: 'personal', memoryBytes: 0, ...o });
const bots = [bot('engineer'), bot('broken', { problem: 'bad bot.json' })];

describe('launch-bot.util', () => {
  it('the implement preset is the one deck.json names', () => {
    expect(isImplementPreset('implement', deck({}))).toBe(true);
    expect(isImplementPreset('build', deck({ implementPreset: 'build' }))).toBe(true);
    expect(isImplementPreset('implement', deck({ implementPreset: 'build' }))).toBe(false);
    expect(isImplementPreset(undefined, deck({}))).toBe(false);
    expect(isImplementPreset('implement', null)).toBe(true);
    expect(isImplementPreset('build', null)).toBe(false);
  });

  it('the implement preset starts on the remembered bot; other presets and plain runs on none', () => {
    const d = deck({ implementBot: 'engineer' });
    expect(initialBot('implement', d, bots)).toBe('engineer');
    expect(initialBot('explain', d, bots)).toBe('');
    expect(initialBot(undefined, d, bots)).toBe('');
  });

  it('no bot when none is remembered, or it is missing here or broken', () => {
    expect(initialBot('implement', deck({ implementBot: null }), bots)).toBe('');
    expect(initialBot('implement', deck({}), bots)).toBe('');
    expect(initialBot('implement', deck({ implementBot: 'gone' }), bots)).toBe('');
    expect(initialBot('implement', deck({ implementBot: 'broken' }), bots)).toBe('');
    expect(initialBot('implement', deck({ implementBot: 'engineer' }), null)).toBe('');
    expect(initialBot('implement', null, bots)).toBe('');
  });

  it('a bot only tags an implement run; elsewhere the run is the bot', () => {
    expect(botMode('implement', deck({}))).toBe('tag');
    expect(botMode('explain', deck({}))).toBe('full');
    expect(botMode(undefined, deck({}))).toBe('full');
  });

  it('before the deck loads, the default implement preset is still only tagged', () => {
    expect(botMode('implement', null)).toBe('tag');
    expect(botMode('explain', null)).toBe('full');
  });

  it('an implement launch sends its pick, an explicit no-bot when the field was shown, else nothing', () => {
    expect(tagBotId('engineer', true)).toBe('engineer');
    expect(tagBotId('', true)).toBe('');
    expect(tagBotId('', false)).toBeUndefined();
  });
});
