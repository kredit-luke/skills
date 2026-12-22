import { describe, expect, it } from 'vitest';
import type { DiffFile } from '../../../../../shared/api';
import { hunkLabel, noHunkLabel, progressKey } from './review-guide.util';

const hunk = (id: string, newStart = 1) => ({ id, header: '@@', oldStart: newStart, newStart, lines: [] });
const files: DiffFile[] = [
  { path: 'src/a.ts', oldPath: null, status: 'modified', binary: false, additions: 1, deletions: 0, hunks: [hunk('h1', 10), hunk('h2', 40)] },
  { path: 'test/a.test.ts', oldPath: null, status: 'added', binary: false, additions: 1, deletions: 0, hunks: [hunk('h3')] },
  { path: 'package-lock.json', oldPath: null, status: 'modified', binary: false, additions: 1, deletions: 0, hunks: [hunk('h4')] },
];

describe('hunkLabel and progressKey', () => {
  it('names a hunk by file and line', () => {
    expect(hunkLabel(files, 'h2')).toBe('a.ts:40');
    expect(hunkLabel(files, 'h9')).toBe('h9');
  });
  it('keys progress by PR and commit', () => {
    expect(progressKey('acme/api', 3, 'abc')).toBe('natterjack.review.acme/api#3@abc');
  });
});

describe('noHunkLabel', () => {
  it('says why a file has no lines to show', () => {
    expect(noHunkLabel({ binary: true, status: 'modified' })).toMatch(/binary/);
    expect(noHunkLabel({ binary: false, status: 'renamed' })).toMatch(/renamed/);
    expect(noHunkLabel({ binary: false, status: 'added' })).toMatch(/empty/);
    expect(noHunkLabel({ binary: false, status: 'deleted' })).toMatch(/deleted/);
  });
});
