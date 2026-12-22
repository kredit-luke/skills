import { describe, expect, it } from 'vitest';
import type { DiffFile, DiffLine } from '../../../../../shared/api';
import { fileTag, fingerprint, neighbours, parseViewed, pathTag, splitRows, tabOf, tooMany, treeRows, unifiedRows, viewedNow, withViewed } from './review-files.util';

/** Lines from "+a", "-b", " c", numbered from `start` on both sides. */
function lines(text: string[], start = 1): DiffLine[] {
  let o = start, n = start;
  return text.map((s) => {
    const t = s[0] as DiffLine['t'];
    return { t, text: s.slice(1), old: t === '+' ? null : o++, new: t === '-' ? null : n++ };
  });
}
function file(path: string, text: string[] = ['+x'], over: Partial<DiffFile> = {}, start = 1): DiffFile {
  const ls = lines(text, start);
  return {
    path, oldPath: null, status: 'modified', binary: false,
    additions: ls.filter((l) => l.t === '+').length, deletions: ls.filter((l) => l.t === '-').length,
    hunks: ls.length ? [{ id: 'h-' + path, header: '@@', oldStart: start, newStart: start, lines: ls }] : [], ...over,
  };
}

describe('tabOf', () => {
  it('opens the guide for an old guided link, the review, and the files for anything else', () => {
    expect([tabOf('guide'), tabOf('review'), tabOf(null), tabOf(undefined), tabOf('nope')]).toEqual(['guide', 'review', 'files', 'files', 'files']);
  });
});

describe('fileTag', () => {
  const two = (a: string, b: string) => ({ path: 'src/a.ts', hunks: [a, b].map((id) => ({ id, header: '', oldStart: 1, newStart: 1, lines: [] })) });
  it('is the strongest of its hunks', () => {
    const g = { tags: { h1: 'generated', h2: 'core', h3: 'formatting', h4: 'test' } as const };
    expect(fileTag(two('h1', 'h2'), g)).toBe('core');
    expect(fileTag(two('h3', 'h1'), g)).toBe('generated');
    expect(fileTag(two('h1', 'h4'), g)).toBe('test');
  });
  it('counts a hunk the guide leaves out as supporting, so the file is not generated', () => {
    expect(fileTag(two('h1', 'h9'), { tags: { h1: 'generated' } })).toBe('supporting');
  });
  it('keeps a lockfile generated when the guide left it out, unless it says core', () => {
    expect(fileTag(file('package-lock.json'), { tags: { 'h-package-lock.json': 'supporting' } })).toBe('generated');
    expect(fileTag(file('package-lock.json'), { tags: { 'h-package-lock.json': 'core' } })).toBe('core');
  });
  it('goes by the path without a guide, or without hunks', () => {
    expect(fileTag(file('package-lock.json'), null)).toBe('generated');
    expect(fileTag(file('src/a.ts'), null)).toBeNull();
    expect(fileTag(file('src/a.spec.ts', []), { tags: {} })).toBe('test');
  });
  it('knows generated and test files by path, and leaves the rest alone', () => {
    for (const p of ['a/yarn.lock', 'src/Api.g.cs', 'src/X.Designer.cs', 'dist/app.min.js', 'Services/Nswag/Client.cs', 'x/__snapshots__/a.snap']) expect(pathTag(p), p).toBe('generated');
    for (const p of ['src/a.test.ts', 'Foo/BarTests.cs', 'pkg/a_test.go', 'server/test/helper.ts', 'test_api.py']) expect(pathTag(p), p).toBe('test');
    for (const p of ['src/latest.ts', 'src/contest/a.ts', 'Block.cs', 'docs/generated-code.md', 'src/protest.cs']) expect(pathTag(p), p).toBeNull();
  });
});

describe('treeRows', () => {
  it('puts folders before files, by name, and joins folders that hold only one folder', () => {
    const rows = treeRows([file('README.md'), file('src/app/core/b.ts'), file('src/app/core/a.ts'), file('src/app/x.ts'), file('api/v1/z.cs')]);
    expect(rows.map((r) => `${' '.repeat(r.depth)}${r.kind === 'dir' ? r.name + '/' : r.name}`)).toEqual([
      'api/v1/', ' z.cs', 'src/app/', ' core/', '  a.ts', '  b.ts', ' x.ts', 'README.md',
    ]);
    expect(rows.find((r) => r.name === 'core')?.path).toBe('src/app/core');
  });
  it('lists every file once', () => {
    const files = [file('a/b/c.ts'), file('a/b.ts'), file('a.ts')];
    expect(treeRows(files).filter((r) => r.file).map((r) => r.path).sort()).toEqual(files.map((f) => f.path).sort());
  });
});

describe('tooMany', () => {
  const n = (path: string, lines: number) => file(path, Array.from({ length: lines }, () => '+x'));
  it('closes the files that no longer fit, and leaves out the ones closed anyway', () => {
    const files = [n('a', 4), n('lock', 50), n('huge', 20), n('b', 5), n('c', 2)];
    expect([...tooMany(files, (p) => p === 'lock', 10)]).toEqual(['huge', 'c']);
    expect(tooMany(files, () => false, 1000).size).toBe(0);
  });
});

describe('viewed files', () => {
  const prints = (files: DiffFile[], sha: string) => new Map(files.map((f) => [f.path, fingerprint(f, sha)]));
  const tickAll = (files: DiffFile[], sha: string) => files.reduce<string | null>((raw, f) => withViewed(raw, f.path, fingerprint(f, sha)), null);

  it('un-ticks only the files a new commit changes', () => {
    const before = [file('a.ts', ['+one']), file('b.ts', ['+two'])];
    const raw = tickAll(before, 's1');
    expect([...viewedNow(parseViewed(raw), prints(before, 's1'))]).toEqual(['a.ts', 'b.ts']);
    const after = [file('a.ts', ['+one']), file('b.ts', ['+two', '+three'])];
    expect([...viewedNow(parseViewed(raw), prints(after, 's2'))]).toEqual(['a.ts']);
  });
  it('keeps a tick when the lines only moved', () => {
    expect(fingerprint(file('a.ts', [' c', '+one'], {}, 40), 's2')).toBe(fingerprint(file('a.ts', [' c', '+one']), 's1'));
  });
  it('tells a removed line from an added one, and a rename from a change in place', () => {
    const at = (text: string[], over: Partial<DiffFile> = {}) => fingerprint(file('a.ts', text, over), 's');
    expect(at(['+x'])).not.toBe(at(['-x']));
    expect(at(['+x'], { status: 'renamed', oldPath: 'z.ts' })).not.toBe(at(['+x']));
  });
  it('un-ticks on any commit a file the diff does not show in full', () => {
    const cases: DiffFile[] = [
      file('logo.png', [], { binary: true }), // binary
      file('big.ts', ['+one'], { additions: 900 }), // cut off
      file('run.sh', []), // only its mode
    ];
    for (const f of cases) {
      expect(fingerprint(f, 's1'), f.path).toBe(fingerprint(f, 's1'));
      expect(fingerprint(f, 's1'), f.path).not.toBe(fingerprint(f, 's2'));
    }
    const renamed = file('new.ts', [], { status: 'renamed', oldPath: 'old.ts' });
    expect(fingerprint(renamed, 's1')).toBe(fingerprint(renamed, 's2'));
  });
  it('un-ticks one file, and starts over from a broken value', () => {
    expect(parseViewed(withViewed('{"a":"1","b":"2"}', 'a', null))).toEqual({ b: '2' });
    for (const bad of [null, 'nope', '[1]', 'null']) expect(parseViewed(bad)).toEqual({});
    expect(parseViewed('{"a":1,"b":"2"}')).toEqual({ b: '2' });
  });
});

describe('diff rows', () => {
  const pairs = (text: string[]) => splitRows(lines(text)).map((r) => [r.left, r.right]);
  it('pairs removed lines with the added ones that replace them, blanks beside the longer run', () => {
    expect(pairs([' a', '-b', '-c', '+d', ' e'])).toEqual([[0, 0], [1, 3], [2, null], [4, 4]]);
    expect(pairs(['-a', '+b', '+c'])).toEqual([[0, 1], [null, 2]]);
  });
  it('shows added or removed lines alone, and starts a new pair after an added run', () => {
    expect(pairs(['+a', '+b'])).toEqual([[null, 0], [null, 1]]);
    expect(pairs(['-a', '-b'])).toEqual([[0, null], [1, null]]);
    expect(pairs(['-a', '+b', '-c', '+d'])).toEqual([[0, 1], [2, 3]]);
  });
  it('keeps every line exactly once in both views', () => {
    const ls = lines([' a', '-b', '+c', '+d', ' e', '-f', '+g']);
    for (const rows of [splitRows(ls), unifiedRows(ls)]) {
      expect([...new Set(rows.flatMap((r) => [r.left, r.right]).filter((i) => i != null))].sort()).toEqual(ls.map((_, i) => i));
    }
    expect(unifiedRows(ls)).toHaveLength(ls.length);
  });
});

describe('neighbours', () => {
  const at = (k: string | null) => { const n = neighbours(['a', 'b', 'c'], (x) => x, k); return [n.prev, n.next]; };
  it('goes through the list, stopping at both ends', () => {
    expect([at('a'), at('b'), at('c')]).toEqual([[null, 'b'], ['a', 'c'], ['b', null]]);
  });
  it('starts at the first when the PR has left the list', () => {
    expect(at('gone')).toEqual([null, 'a']);
    expect(neighbours([], (x: string) => x, 'a')).toEqual({ prev: null, next: null });
  });
});
