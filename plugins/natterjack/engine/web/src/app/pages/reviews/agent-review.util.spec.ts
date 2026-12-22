import { describe, expect, it } from 'vitest';
import type { AgentFinding } from '../../../../../shared/api';
import { commentBody, groupFindings, initialPicks, placeOf, postedIn, reviewKey, withPosted } from './agent-review.util';

function finding(over: Partial<AgentFinding> = {}): AgentFinding {
  return { id: 'f1', category: 'bug', severity: 'high', title: 'Off by one', text: 'Use <=.', file: 'src/a.ts', line: 4, onDiff: true, ...over };
}

describe('agent review findings', () => {
  it('groups in page order and leaves empty groups out', () => {
    const g = groupFindings([finding({ id: 'a', category: 'nitpick' }), finding({ id: 'b', category: 'security' }), finding({ id: 'c' })]);
    expect(g.map((x) => [x.label, x.items.map((f) => f.id)])).toEqual([['Bugs', ['c']], ['Security', ['b']], ['Nitpicks', ['a']]]);
  });

  it('picks everything but nitpicks at first', () => {
    const fs = [finding({ id: 'a' }), finding({ id: 'b', category: 'nitpick' }), finding({ id: 'c', category: 'performance' })];
    expect([...initialPicks(fs, true)]).toEqual(['a', 'c']);
    expect([...initialPicks(fs, false)]).toEqual([]);
  });

  it('writes the comment with the category, severity, edited text and the agent', () => {
    expect(commentBody(finding(), ' Use < instead. ', 'Codex')).toBe('**Bug (high): Off by one**\n\nUse < instead.\n\n<sub>Found by Codex in an agent review.</sub>');
    expect(commentBody(finding({ category: 'nitpick' }), '', 'Claude Code')).toBe('**Nitpick: Off by one**\n\n<sub>Found by Claude Code in an agent review.</sub>');
  });

  it('names the place', () => {
    expect(placeOf(finding())).toBe('src/a.ts:4');
    expect(placeOf(finding({ line: null }))).toBe('src/a.ts');
    expect(placeOf(finding({ file: null, line: null }))).toBe('');
  });

  it('reviewKey tells reviews apart: ids restart at f1 in every review', () => {
    expect(reviewKey({ sha: 'abc', agent: 'codex', at: 't1' })).not.toBe(reviewKey({ sha: 'abc', agent: 'codex', at: 't2' }));
  });

  it('posted findings are kept per review, and read back for that review only', () => {
    let raw = withPosted(null, 'r1', ['f1', 'f2']);
    raw = withPosted(raw, 'r1', ['f2', 'f3']);
    expect([...postedIn(raw, 'r1')]).toEqual(['f1', 'f2', 'f3']);
    expect(postedIn(raw, 'r2').size).toBe(0);
  });

  it('only the newest reviews are kept, and a broken stored value reads as nothing posted', () => {
    let raw: string | null = null;
    for (let i = 1; i <= 12; i++) raw = withPosted(raw, 'r' + i, ['f1']);
    expect(postedIn(raw, 'r1').size).toBe(0);
    expect(postedIn(raw, 'r12').has('f1')).toBe(true);
    expect(Object.keys(JSON.parse(raw!)).length).toBe(10);
    expect(postedIn('{nope', 'r1').size).toBe(0);
    expect(postedIn('[1,2]', 'r1').size).toBe(0);
  });
});
