import { describe, expect, it } from 'vitest';
import type { DiffFile, DiffLine, ReviewThread, ReviewThreadComment } from '../../../../../shared/api';
import { renderMd } from '../../core/markdown';
import { BODY_SHOWN, cleanBody, lineLabel, placeThreads, rowKey, threadsForDiff, threadsWaiting, toggleAction, withReply, withState } from './review-threads.util';

const L = (t: DiffLine['t'], old: number | null, nw: number | null, text = ''): DiffLine => ({ t, text, old, new: nw });
// src/a.ts: line 10 is context on both sides, old 11 was deleted, new 11 was added, then context 12/12.
const files: DiffFile[] = [
  { path: 'src/a.ts', oldPath: null, status: 'modified', binary: false, additions: 1, deletions: 1, hunks: [
    { id: 'h1', header: '@@', oldStart: 10, newStart: 10, lines: [L(' ', 10, 10), L('-', 11, null), L('+', null, 11), L(' ', 12, 12)] },
  ] },
  { path: 'src/b.ts', oldPath: null, status: 'modified', binary: false, additions: 1, deletions: 0, hunks: [
    { id: 'h2', header: '@@', oldStart: 1, newStart: 1, lines: [L('+', null, 1)] },
  ] },
];

const comment = (over: Partial<ReviewThreadComment> = {}): ReviewThreadComment => ({
  id: 'C1', author: 'kim', authorIsBot: false, body: 'Hm.', createdAt: '2026-10-02T00:00:00Z', url: 'u', pending: false, ...over,
});
const thread = (over: Partial<ReviewThread> = {}): ReviewThread => ({
  id: 'T1', path: 'src/a.ts', side: 'RIGHT', line: 11, startLine: null, originalLine: 11, originalStartLine: null, subject: 'LINE',
  isResolved: false, isOutdated: false, canResolve: true, canUnresolve: false, canReply: true, resolvedBy: null, comments: [comment()], ...over,
});
const at = (path: string, l: DiffLine, threads: ReviewThread[]) => (placeThreads(files, threads).at.get(rowKey(path, l)) || []).map((t) => t.id);
const rows = files[0].hunks[0].lines;

describe('placeThreads', () => {
  it('puts a thread on an added line on that line', () => {
    expect(at('src/a.ts', rows[2], [thread()])).toEqual(['T1']);
  });

  it('puts a thread on a deleted line (the old side) on the deleted row', () => {
    expect(at('src/a.ts', rows[1], [thread({ side: 'LEFT', line: 11 })])).toEqual(['T1']);
    expect(at('src/a.ts', rows[2], [thread({ side: 'LEFT', line: 11 })])).toEqual([]);
  });

  it('puts a thread on a context line from either side on the same row', () => {
    expect(at('src/a.ts', rows[3], [thread({ side: 'RIGHT', line: 12 })])).toEqual(['T1']);
    expect(at('src/a.ts', rows[3], [thread({ side: 'LEFT', line: 12 })])).toEqual(['T1']);
    expect(at('src/a.ts', rows[0], [thread({ side: 'LEFT', line: 10 })])).toEqual(['T1']);
  });

  it('prefers a deleted row over a context row for the old side', () => {
    // Two rows claiming old line 5 can't come from one real diff, but the deleted one wins if they do.
    const odd: DiffFile[] = [{ ...files[0], hunks: [{ id: 'h', header: '@@', oldStart: 5, newStart: 5, lines: [L(' ', 5, 5), L('-', 5, null)] }] }];
    const p = placeThreads(odd, [thread({ side: 'LEFT', line: 5 })]);
    expect(p.at.get(rowKey('src/a.ts', odd[0].hunks[0].lines[1]))?.map((t) => t.id)).toEqual(['T1']);
    expect(p.at.has(rowKey('src/a.ts', odd[0].hunks[0].lines[0]))).toBe(false);
  });

  it('anchors a multi-line thread on its last line', () => {
    expect(at('src/a.ts', rows[3], [thread({ startLine: 10, line: 12 })])).toEqual(['T1']);
    expect(at('src/a.ts', rows[0], [thread({ startLine: 10, line: 12 })])).toEqual([]);
  });

  it('keeps several threads on one line in order', () => {
    expect(at('src/a.ts', rows[2], [thread({ id: 'T1' }), thread({ id: 'T2' })])).toEqual(['T1', 'T2']);
  });

  it('sends outdated, file-level and unplaceable threads elsewhere, by path then original line', () => {
    const p = placeThreads(files, [
      thread({ id: 'out', path: 'src/b.ts', line: null, originalLine: 40, isOutdated: true }),
      thread({ id: 'file', path: 'src/a.ts', subject: 'FILE', line: null, originalLine: null }),
      thread({ id: 'cut', path: 'src/a.ts', line: 300, originalLine: 300 }),
      thread({ id: 'gone', path: 'src/zz.ts', line: 3, originalLine: 3 }),
      thread({ id: 'early', path: 'src/a.ts', line: null, originalLine: 2, isOutdated: true }),
      thread({ id: 'here', path: 'src/b.ts', line: 1, originalLine: 1 }),
    ]);
    expect(p.elsewhere.map((t) => t.id)).toEqual(['file', 'early', 'cut', 'out', 'gone']);
    expect([...p.at.values()].flat().map((t) => t.id)).toEqual(['here']);
  });

  it('sends a file-level thread elsewhere even when it carries a line', () => {
    expect(placeThreads(files, [thread({ subject: 'FILE' })]).elsewhere.map((t) => t.id)).toEqual(['T1']);
  });
});

describe('toggleAction', () => {
  it('offers resolve or reopen only when GitHub lets the viewer', () => {
    expect(toggleAction(thread({ isResolved: false, canResolve: true }))).toBe('resolve');
    expect(toggleAction(thread({ isResolved: false, canResolve: false, canUnresolve: true }))).toBe(null);
    expect(toggleAction(thread({ isResolved: true, canUnresolve: true }))).toBe('reopen');
    expect(toggleAction(thread({ isResolved: true, canResolve: true, canUnresolve: false }))).toBe(null);
  });
});

describe('withReply and withState', () => {
  it('appends a reply without changing the original', () => {
    const t = thread();
    const u = withReply(t, comment({ id: 'C2' }));
    expect(u.comments.map((c) => c.id)).toEqual(['C1', 'C2']);
    expect(t.comments.map((c) => c.id)).toEqual(['C1']);
  });

  it('replaces the optimistic copy with the posted one, and never adds a comment twice', () => {
    const t = withReply(thread(), comment({ id: 'local-1', body: 'draft' }));
    const u = withReply(t, comment({ id: 'C2', body: 'posted' }), 'local-1');
    expect(u.comments.map((c) => [c.id, c.body])).toEqual([['C1', 'Hm.'], ['C2', 'posted']]);
    expect(withReply(u, comment({ id: 'C2' })).comments.length).toBe(2);
  });

  it('takes the new resolved state and permissions', () => {
    const u = withState(thread(), { id: 'T1', isResolved: true, resolvedBy: 'me', canResolve: false, canUnresolve: true });
    expect([u.isResolved, u.resolvedBy, u.canResolve, u.canUnresolve, u.comments.length]).toEqual([true, 'me', false, true, 1]);
  });
});

describe('lineLabel', () => {
  it('names the file and original line, a range, or just the file', () => {
    expect(lineLabel(thread({ originalLine: 40 }))).toBe('src/a.ts:40');
    expect(lineLabel(thread({ originalStartLine: 38, originalLine: 40 }))).toBe('src/a.ts:38-40');
    expect(lineLabel(thread({ originalStartLine: 40, originalLine: 40 }))).toBe('src/a.ts:40');
    expect(lineLabel(thread({ subject: 'FILE', originalLine: null }))).toBe('src/a.ts');
  });
});

describe('cleanBody', () => {
  it('strips complete HTML comments, including big multi-line ones', () => {
    expect(cleanBody('Fix this.<!-- bot state: {"a":1}\nmore -->\nThanks')).toBe('Fix this.\nThanks');
  });

  it('keeps the text after a lone <!--, and comments or images written in code', () => {
    expect(cleanBody('Use `<!--` to open the marker, then add the ticket id below')).toBe('Use `<!--` to open the marker, then add the ticket id below');
    expect(cleanBody('Real text <!-- never closed')).toBe('Real text <!-- never closed');
    expect(cleanBody('Wrap it: `<!-- id -->` then ![x](u)')).toBe('Wrap it: `<!-- id -->` then [x](u)');
    expect(cleanBody('```html\n<!-- keep -->\n![a](b)\n```\n<!-- drop -->ok')).toBe('```html\n<!-- keep -->\n![a](b)\n```\nok');
  });

  it('turns images into plain links so nothing is fetched', () => {
    expect(cleanBody('See ![screenshot](https://x.io/a.png) here')).toBe('See [screenshot](https://x.io/a.png) here');
    expect(cleanBody('![](https://x.io/b.png)')).toBe('[image](https://x.io/b.png)');
  });

  it('leaves ordinary markdown alone', () => {
    expect(cleanBody('Use `retry()` and [docs](https://x.io)')).toBe('Use `retry()` and [docs](https://x.io)');
  });
});

describe('threadsForDiff', () => {
  const t = (head: string | null | undefined) => ({ open: true, head, threads: [thread()] });
  it('shows threads read at the commit whose diff is on screen', () => {
    expect(threadsForDiff({ sha: 'abc' }, t('abc')).map((x) => x.id)).toEqual(['T1']);
  });

  it('shows none while the diff and the threads are for different commits (just after a push)', () => {
    expect(threadsForDiff({ sha: 'old' }, t('new'))).toEqual([]);
  });

  it('shows none before both have loaded, and keeps threads with no head', () => {
    expect(threadsForDiff(null, t('abc'))).toEqual([]);
    expect(threadsForDiff({ sha: 'abc' }, null)).toEqual([]);
    expect(threadsForDiff({ sha: 'abc' }, t(null)).length).toBe(1);
  });
});

describe('threadsWaiting', () => {
  const t = (head: string | null) => ({ open: true, head, threads: [thread(), thread({ id: 'T2' })] });
  it('counts the threads hidden for being read at another commit', () => {
    expect(threadsWaiting({ sha: 'old' }, t('new'))).toBe(2);
  });

  it('is 0 when they match, have no head, or either is missing', () => {
    expect(threadsWaiting({ sha: 'abc' }, t('abc'))).toBe(0);
    expect(threadsWaiting({ sha: 'abc' }, t(null))).toBe(0);
    expect(threadsWaiting(null, t('abc'))).toBe(0);
    expect(threadsWaiting({ sha: 'abc' }, null)).toBe(0);
  });
});

describe('comment bodies written to hang the page', () => {
  // GitHub allows 65,536 characters; these took seconds each before cleanBody was one linear pass.
  const crafted = ['<!--'.repeat(16_000), '!['.repeat(32_000), '['.repeat(65_000), '<http://a'.repeat(7_000), '[[x'.repeat(21_000)];

  it('cuts a body past BODY_SHOWN characters and says so', () => {
    const out = cleanBody('a'.repeat(BODY_SHOWN + 10));
    expect(out.startsWith('a'.repeat(BODY_SHOWN))).toBe(true);
    expect(out).toContain('(Cut at 20,000 characters: the rest is on GitHub.)');
    expect(cleanBody('short')).toBe('short');
  });

  it('cleans and renders each in well under a second', () => {
    for (const body of crafted) {
      const t0 = performance.now();
      renderMd(cleanBody(body));
      expect(performance.now() - t0, body.slice(0, 12)).toBeLessThan(1000);
    }
  });
});
