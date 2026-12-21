import { describe, expect, it } from 'vitest';
import type { DiffLine, ReviewLocate } from '../../../../../shared/api';
import { githubFileUrl, localLine, locateQuery, menuItems, oldSideLine, type OpenInTarget } from './open-in.util';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const PR = 'https://github.com/acme/api/pull/7';
const target = (over: Partial<OpenInTarget> = {}): OpenInTarget => ({
  hosted: false, repo: 'acme/api', sha: SHA, prUrl: PR, path: 'src/app.ts', oldPath: null, line: 12, oldLine: 12, deleted: false, ...over,
});
const file = (over: Partial<ReviewLocate['file']> = {}): ReviewLocate['file'] => ({
  exists: true, abs: 'C:/work/worktrees/ENG-12/api/src/app.ts', explorePath: 'worktrees/ENG-12/api/src/app.ts', ...over,
});
const loc = (over: Partial<ReviewLocate> = {}): ReviewLocate => ({
  kind: 'branch', workspace: 'ENG-12', branch: 'feature/ENG-12', atHead: true, headSha: '0123456', file: file(), ...over,
});
const mainLoc = (over: Partial<ReviewLocate> = {}): ReviewLocate =>
  loc({ kind: 'main', workspace: 'Main Workspace', branch: 'develop', atHead: false, file: file({ abs: 'C:/work/api/src/app.ts', explorePath: 'api/src/app.ts' }), ...over });
const byId = (items: ReturnType<typeof menuItems>, id: string) => items.find((i) => i.id === id);

describe('menuItems', () => {
  it('a worktree on the PR branch at its commit: all three open, labelled with the copy', () => {
    const items = menuItems(loc(), target());
    expect(items.map((i) => i.id)).toEqual(['explore', 'vscode', 'github']);
    const ex = byId(items, 'explore')!;
    expect(ex.disabled).toBe(false);
    expect(ex.detail).toBe("PR branch in ENG-12 · at the PR's commit");
    expect(ex.href).toBe('/explore?path=worktrees%2FENG-12%2Fapi%2Fsrc%2Fapp.ts&line=12');
    expect(ex.newTab).toBe(true);
    const vs = byId(items, 'vscode')!;
    expect(vs.detail).toBe("PR branch in ENG-12 · at the PR's commit");
    expect(vs.href).toBe('vscode://file/C:/work/worktrees/ENG-12/api/src/app.ts:12');
    expect(vs.newTab).toBe(false);
    const gh = byId(items, 'github')!;
    expect(gh.href).toBe(`https://github.com/acme/api/blob/${SHA}/src/app.ts#L12`);
    expect(gh.disabled).toBe(false);
  });

  it('on the PR branch but not at its commit names the copy\'s commit', () => {
    const items = menuItems(loc({ atHead: false, headSha: 'abc1234' }), target());
    expect(byId(items, 'explore')!.detail).toBe("PR branch in ENG-12 · not at the PR's commit (abc1234)");
    expect(byId(items, 'vscode')!.detail).toBe("PR branch in ENG-12 · not at the PR's commit (abc1234)");
  });

  it('nobody has the branch: the main copy, named by the branch it is on (no branch name when detached)', () => {
    const main = mainLoc();
    expect(byId(menuItems(main, target()), 'explore')!.detail).toBe("develop's copy, not the PR's");
    expect(byId(menuItems({ ...main, branch: 'release/2.0' }, target()), 'explore')!.detail).toBe("release/2.0's copy, not the PR's");
    expect(byId(menuItems({ ...main, branch: null }, target()), 'vscode')!.detail).toBe("the main checkout's copy, not the PR's");
  });

  it('the main copy is the diff\'s old side: Explore and VS Code open the old line, and say so', () => {
    const t = target({ line: 40, oldLine: 31 });
    const items = menuItems(mainLoc(), t);
    expect(byId(items, 'explore')!.href).toBe('/explore?path=api%2Fsrc%2Fapp.ts&line=31');
    expect(byId(items, 'vscode')!.href).toBe('vscode://file/C:/work/api/src/app.ts:31');
    expect(byId(items, 'explore')!.detail).toBe("develop's copy, not the PR's · opens line 31");
    expect(byId(items, 'github')!.href).toBe(`https://github.com/acme/api/blob/${SHA}/src/app.ts#L40`);
    // A copy on the PR's branch keeps the new side.
    const onBranch = menuItems(loc(), t);
    expect(byId(onBranch, 'explore')!.href).toBe('/explore?path=worktrees%2FENG-12%2Fapi%2Fsrc%2Fapp.ts&line=40');
    expect(byId(onBranch, 'vscode')!.href).toBe('vscode://file/C:/work/worktrees/ENG-12/api/src/app.ts:40');
    expect(byId(onBranch, 'explore')!.detail).toBe("PR branch in ENG-12 · at the PR's commit");
  });

  it('a renamed file on the main copy opens its old path (the server looked it up), and says so', () => {
    const t = target({ path: 'src/renamed.ts', oldPath: 'src/app.ts', line: 5, oldLine: 5 });
    expect(byId(menuItems(mainLoc(), t), 'explore')!.detail).toBe("develop's copy, not the PR's · opens src/app.ts");
    expect(byId(menuItems(mainLoc(), { ...t, oldLine: 3 }), 'vscode')!.detail).toBe("develop's copy, not the PR's · opens src/app.ts at line 3");
    expect(byId(menuItems(loc(), t), 'explore')!.detail).toBe("PR branch in ENG-12 · at the PR's commit");
  });

  it('a file not on disk here (the PR adds it): Explore and VS Code off, GitHub on', () => {
    const items = menuItems(loc({ kind: 'main', file: { exists: false, abs: null, explorePath: null } }), target());
    for (const id of ['explore', 'vscode']) {
      expect(byId(items, id)!.disabled).toBe(true);
      expect(byId(items, id)!.reason).toBe('Not on disk here');
      expect(byId(items, id)!.href).toBeNull();
    }
    expect(byId(items, 'github')!.disabled).toBe(false);
  });

  it('a copy outside the workspace folder: Explore off, VS Code on', () => {
    const items = menuItems(loc({ file: file({ explorePath: null }) }), target());
    expect(byId(items, 'explore')!.disabled).toBe(true);
    expect(byId(items, 'explore')!.reason).toBe('Outside the workspace');
    expect(byId(items, 'vscode')!.disabled).toBe(false);
  });

  it('hosted: no VS Code, Explore labelled with the main copy', () => {
    const main = mainLoc({ branch: 'main', file: file({ abs: null, explorePath: 'api/src/app.ts' }) });
    const items = menuItems(main, target({ hosted: true }));
    expect(items.map((i) => i.id)).toEqual(['explore', 'github']);
    expect(byId(items, 'explore')!.detail).toBe("main's copy, not the PR's");
    expect(byId(items, 'explore')!.disabled).toBe(false);
  });

  it('while finding the copy, and when that failed or no copy exists', () => {
    expect(byId(menuItems(null, target()), 'explore')!.reason).toBe('Finding the local copy…');
    expect(byId(menuItems(null, target(), 'Boom'), 'vscode')!.reason).toBe('Boom');
    const none = menuItems(loc({ kind: 'none', workspace: null, file: { exists: false, abs: null, explorePath: null } }), target());
    expect(byId(none, 'explore')!.reason).toBe('No copy of acme/api here');
    expect(byId(none, 'github')!.disabled).toBe(false);
  });

  it('a file name (no line) opens at the top', () => {
    const items = menuItems(loc(), target({ line: null, oldLine: null }));
    expect(byId(items, 'explore')!.href).toBe('/explore?path=worktrees%2FENG-12%2Fapi%2Fsrc%2Fapp.ts');
    expect(byId(items, 'vscode')!.href).toBe('vscode://file/C:/work/worktrees/ENG-12/api/src/app.ts');
    expect(byId(items, 'github')!.href).toBe(`https://github.com/acme/api/blob/${SHA}/src/app.ts`);
    expect(byId(menuItems(mainLoc(), target({ line: null, oldLine: null })), 'explore')!.href).toBe('/explore?path=api%2Fsrc%2Fapp.ts');
  });

  it('a deleted line: on a branch copy the nearby new line, on the main copy its own line, on GitHub the PR\'s files', () => {
    const t = target({ line: 20, oldLine: 18, deleted: true });
    const onBranch = menuItems(loc(), t);
    expect(byId(onBranch, 'explore')!.href).toContain('&line=20');
    expect(byId(onBranch, 'explore')!.detail).toBe("PR branch in ENG-12 · at the PR's commit · opens line 20");
    const onMain = menuItems(mainLoc(), t);
    expect(byId(onMain, 'explore')!.href).toContain('&line=18');
    expect(byId(onMain, 'explore')!.detail).toBe("develop's copy, not the PR's");
    // Old-side numbers count from the merge base, which the diff doesn't name: the PR's files view, not a base commit.
    const gh = byId(onBranch, 'github')!;
    expect(gh.href).toBe(`${PR}/files`);
    expect(gh.detail).toBe("The PR's changes");
  });
});

describe('githubFileUrl', () => {
  it('encodes each path segment and leaves out a missing line', () => {
    expect(githubFileUrl('acme/api', 'release/1.0', 'docs/a b#.md', 3)).toBe('https://github.com/acme/api/blob/release/1.0/docs/a%20b%23.md#L3');
    expect(githubFileUrl('acme/api', SHA, 'a.ts', null)).toBe(`https://github.com/acme/api/blob/${SHA}/a.ts`);
  });
});

const l = (t: DiffLine['t'], o: number | null, n: number | null): DiffLine => ({ t, text: '', old: o, new: n });

describe('localLine', () => {
  const lines = [l(' ', 9, 9), l('-', 10, null), l('-', 11, null), l('+', null, 10), l(' ', 12, 11)];
  it('a line with a new number is that number', () => { expect(localLine(lines, 0)).toBe(9); expect(localLine(lines, 3)).toBe(10); });
  it('a deleted line takes the next new-side line, else the one before', () => {
    expect(localLine(lines, 1)).toBe(10);
    expect(localLine([l(' ', 4, 4), l('-', 5, null)], 1)).toBe(4);
    expect(localLine([l('-', 1, null)], 0)).toBeNull();
  });
});

describe('oldSideLine', () => {
  const lines = [l(' ', 9, 9), l('-', 10, null), l('-', 11, null), l('+', null, 10), l('+', null, 11), l(' ', 12, 12)];
  it('a context or deleted line is its old number', () => {
    expect(oldSideLine(lines, 0, 9)).toBe(9);
    expect(oldSideLine(lines, 2, 9)).toBe(11);
    expect(oldSideLine(lines, 5, 9)).toBe(12);
  });
  it('an added line takes the nearest line before it in the hunk with an old number', () => {
    expect(oldSideLine(lines, 3, 9)).toBe(11);
    expect(oldSideLine(lines, 4, 9)).toBe(11);
  });
  it('an added line with none before it takes the hunk\'s old start (none for a new file)', () => {
    expect(oldSideLine([l('+', null, 5), l(' ', 7, 6)], 0, 7)).toBe(7);
    expect(oldSideLine([l('+', null, 1), l('+', null, 2)], 1, 0)).toBeNull();
    expect(oldSideLine(lines, 99, 9)).toBeNull();
  });
});

describe('locateQuery', () => {
  it('names the repo, branch, commit and path, plus a renamed file\'s old path and a fork', () => {
    expect(locateQuery({ repo: 'acme/api', branch: 'feature/x', cross: false, sha: SHA, path: 'src/a b.ts', oldPath: null }))
      .toBe(`repo=acme%2Fapi&branch=feature%2Fx&sha=${SHA}&path=src%2Fa%20b.ts`);
    expect(locateQuery({ repo: 'acme/api', branch: 'main', cross: true, sha: SHA, path: 'src/new.ts', oldPath: 'src/old.ts' }))
      .toBe(`repo=acme%2Fapi&branch=main&sha=${SHA}&path=src%2Fnew.ts&oldPath=src%2Fold.ts&cross=1`);
  });
});
