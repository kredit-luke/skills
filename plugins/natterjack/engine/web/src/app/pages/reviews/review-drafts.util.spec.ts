import { describe, expect, it } from 'vitest';
import type { DraftComment } from './review-guide.util';
import { parseDrafts, withoutSent } from './review-drafts.util';

describe('parseDrafts', () => {
  it('loads what 0.42.0 saved unchanged', () => {
    const saved: DraftComment[] = [
      { path: 'src/a.ts', line: 3, body: 'Rename this.', sha: 'abc1234' },
      { path: 'src/b.ts', line: 10, body: 'Why?' },
    ];
    expect(parseDrafts(JSON.stringify(saved))).toEqual(saved);
  });

  it('drops malformed entries and keeps the good ones', () => {
    const raw = JSON.stringify([null, 'x', { path: 'a', line: 1.5, body: 'b' }, { path: 'a', line: 2 }, { path: 3, line: 2, body: 'b' }, { path: 'ok.ts', line: 7, body: 'Fine.' }]);
    expect(parseDrafts(raw)).toEqual([{ path: 'ok.ts', line: 7, body: 'Fine.' }]);
  });

  it('gives none for nothing saved, broken JSON or a non-array', () => {
    expect(parseDrafts(null)).toEqual([]);
    expect(parseDrafts('{not json')).toEqual([]);
    expect(parseDrafts('{"path":"a"}')).toEqual([]);
  });
});

describe('withoutSent', () => {
  const a: DraftComment = { path: 'a.ts', line: 1, body: 'One.', sha: 's1' };
  const b: DraftComment = { path: 'b.ts', line: 2, body: 'Two.', sha: 's1' };

  it('removes the drafts that were sent', () => {
    expect(withoutSent([a, b], [a])).toEqual([b]);
  });

  it('matches by content, so a copy (re-read from storage, or kept for a new commit) is removed too', () => {
    expect(withoutSent([{ ...a, sha: 's2' }, b], [a])).toEqual([b]);
  });

  it('removes one copy per draft sent', () => {
    expect(withoutSent([a, { ...a }, b], [a])).toEqual([{ ...a }, b]);
  });
});
