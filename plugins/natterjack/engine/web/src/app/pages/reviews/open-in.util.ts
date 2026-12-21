/**
 * The guided review's "open this file" menu: Explore, VS Code and GitHub, for a file of the
 * PR's diff at one of its lines. Pure functions; the copy that opens locally comes from
 * GET /api/reviews/locate (ReviewLocate).
 *
 * A copy on the PR's branch is the diff's new side: it opens at the file's path and the line's
 * new number. The main checkout's copy (not the PR's) is the diff's old side: it opens at the
 * file's old path (a rename) and the line's old number.
 */
import type { DiffLine, ReviewLocate } from '../../../../../shared/api';
import { vscodeUrl } from '../../core/util';

/** What a menu is opened on. */
export interface OpenInTarget {
  hosted: boolean;
  /** "owner/name". */
  repo: string;
  /** The PR's head commit. */
  sha: string;
  /** The PR's page on GitHub. */
  prUrl: string;
  /** The file's path in the PR, and its old path when renamed. */
  path: string;
  oldPath: string | null;
  /** The line on the new side (a copy on the PR's branch, GitHub); null: the top of the file. */
  line: number | null;
  /** The line on the old side (the main checkout's copy); null: the top of the file. */
  oldLine: number | null;
  /** The line (or file) is gone in the PR. */
  deleted: boolean;
}

export interface OpenInItem {
  id: 'explore' | 'vscode' | 'github';
  label: string;
  /** Which copy opens, or (disabled) why it can't. */
  detail: string | null;
  href: string | null;
  /** Open in a new browser tab (Explore and GitHub; a vscode: link hands off to the app). */
  newTab: boolean;
  disabled: boolean;
  reason: string | null;
}

/** Each path segment encoded, so "#", "?" and spaces stay part of the path. */
const segs = (p: string) => p.split('/').map(encodeURIComponent).join('/');

/** A file on GitHub at a commit or branch, at a line when given one. */
export function githubFileUrl(repo: string, ref: string, path: string, line: number | null): string {
  return `https://github.com/${repo}/blob/${segs(ref)}/${segs(path)}${line ? '#L' + line : ''}`;
}

/** The new-side line for a diff line: its new number, or for a deleted line the next new-side line (else the one before). */
export function localLine(lines: DiffLine[], i: number): number | null {
  const at = lines[i];
  if (!at) return null;
  if (at.new != null) return at.new;
  for (let j = i + 1; j < lines.length; j++) if (lines[j].new != null) return lines[j].new;
  for (let j = i - 1; j >= 0; j--) if (lines[j].new != null) return lines[j].new;
  return null;
}

/**
 * The old-side line for a diff line of a hunk: its old number, or for an added line the old
 * number of the nearest line before it in the hunk (else the hunk's old start; 0, a new file, is none).
 */
export function oldSideLine(lines: DiffLine[], i: number, oldStart: number): number | null {
  if (!lines[i]) return null;
  for (let j = i; j >= 0; j--) if (lines[j].old != null) return lines[j].old;
  return oldStart > 0 ? oldStart : null;
}

/** GET /api/reviews/locate's query for a file of the PR (oldPath: a renamed file, looked up on the main copy). */
export function locateQuery(q: { repo: string; branch: string; cross: boolean; sha: string; path: string; oldPath: string | null }): string {
  const e = encodeURIComponent;
  return `repo=${e(q.repo)}&branch=${e(q.branch)}&sha=${e(q.sha)}&path=${e(q.path)}`
    + (q.oldPath && q.oldPath !== q.path ? `&oldPath=${e(q.oldPath)}` : '') + (q.cross ? '&cross=1' : '');
}

/** Which copy opens: the PR's branch in a workspace (at its commit or not), or the main checkout's copy, named by its branch. */
export function copyLabel(l: ReviewLocate): string | null {
  if (l.kind === 'branch') {
    return `PR branch in ${l.workspace} · ${l.atHead ? "at the PR's commit" : `not at the PR's commit (${l.headSha})`}`;
  }
  if (l.kind === 'main') return l.branch ? `${l.branch}'s copy, not the PR's` : "the main checkout's copy, not the PR's";
  return null;
}

/** Where the local copy opens: the new side on the PR's branch, the old side on the main copy. */
function localAt(l: ReviewLocate, t: OpenInTarget): { path: string; line: number | null } {
  return l.kind === 'main' ? { path: t.oldPath ?? t.path, line: t.oldLine } : { path: t.path, line: t.line };
}

/** The copy's label, plus the path and line it opens when they aren't the ones the menu's heading names. */
function localLabel(l: ReviewLocate, t: OpenInTarget): string | null {
  const copy = copyLabel(l);
  if (!copy) return null;
  const at = localAt(l, t);
  const shown = t.deleted ? t.oldLine : t.line; // the heading names a deleted line by its old number
  const where = [at.path !== t.path ? at.path : null, at.line != null && at.line !== shown ? `line ${at.line}` : null].filter(Boolean);
  return where.length ? `${copy} · opens ${where.join(' at ')}` : copy;
}

/**
 * The menu's items. `locate` null: still being found (or `error` says why it failed).
 * Hosted dashboards have no VS Code item (the files aren't on the person's computer).
 */
export function menuItems(locate: ReviewLocate | null, t: OpenInTarget, error: string | null = null): OpenInItem[] {
  const off = (id: OpenInItem['id'], label: string, reason: string): OpenInItem =>
    ({ id, label, detail: reason, href: null, newTab: id !== 'vscode', disabled: true, reason });
  const localReason = error ?? (!locate ? 'Finding the local copy…'
    : locate.kind === 'none' ? `No copy of ${t.repo} here`
    : !locate.file.exists ? 'Not on disk here' : null);
  const copy = locate ? localLabel(locate, t) : null;
  const line = locate ? localAt(locate, t).line : null;

  const explore: OpenInItem = localReason ? off('explore', 'Open in Explore', localReason)
    : !locate!.file.explorePath ? off('explore', 'Open in Explore', 'Outside the workspace')
    : {
      id: 'explore', label: 'Open in Explore', detail: copy, newTab: true, disabled: false, reason: null,
      href: '/explore?path=' + encodeURIComponent(locate!.file.explorePath) + (line ? '&line=' + line : ''),
    };
  const vscode: OpenInItem = localReason ? off('vscode', 'Open in VS Code', localReason)
    : !locate!.file.abs ? off('vscode', 'Open in VS Code', 'Not on disk here')
    : { id: 'vscode', label: 'Open in VS Code', detail: copy, href: vscodeUrl(locate!.file.abs, line), newTab: false, disabled: false, reason: null };
  // A deleted line's old number counts from the merge base, which the diff doesn't name (the base
  // branch's tip has moved on): the PR's files view shows it in place.
  const github: OpenInItem = {
    id: 'github', label: 'Open on GitHub', newTab: true, disabled: false, reason: null,
    detail: t.deleted ? "The PR's changes" : "The PR's commit",
    href: t.deleted ? t.prUrl.replace(/\/+$/, '') + '/files' : githubFileUrl(t.repo, t.sha, t.path, t.line),
  };
  return t.hosted ? [explore, github] : [explore, vscode, github];
}
