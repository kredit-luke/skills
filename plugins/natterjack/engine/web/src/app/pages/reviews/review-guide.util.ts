import type { DiffFile } from '../../../../../shared/api';

/** The guide's chapters, in reading order; each can be ticked off as read. */
export const CHAPTERS = ['intent', 'core', 'consequences', 'supporting', 'risk', 'security', 'questions'] as const;
export type Chapter = typeof CHAPTERS[number];

/** Where a hunk starts, for its link text: "src/http.ts:42". */
export function hunkLabel(files: DiffFile[], id: string): string {
  for (const f of files) {
    const h = f.hunks.find((x) => x.id === id);
    if (h) return `${f.path.split('/').pop()}:${h.newStart || h.oldStart}`;
  }
  return id;
}

/** A line comment not posted yet (the PR's new side), with the commit whose diff it was written on. */
export interface DraftComment { path: string; line: number; body: string; sha?: string }

/** Where a PR's draft line comments are kept in this browser. */
export function draftsKey(repo: string, n: number): string { return `natterjack.review-drafts.${repo}#${n}`; }

/** The localStorage key for a reviewer's chapter checklist on one commit of one PR. */
export function progressKey(repo: string, number: number, sha: string): string {
  return `natterjack.review.${repo}#${number}@${sha}`;
}

/** What a file with no lines to show is: binary, a pure rename, an empty file added or deleted, or a mode change. */
export function noHunkLabel(f: Pick<DiffFile, 'binary' | 'status'>): string {
  if (f.binary) return 'binary file, not shown.';
  if (f.status === 'renamed') return 'renamed, contents unchanged.';
  if (f.status === 'added') return 'new empty file.';
  if (f.status === 'deleted') return 'deleted (it was empty).';
  return 'no line changes (mode or metadata only).';
}
