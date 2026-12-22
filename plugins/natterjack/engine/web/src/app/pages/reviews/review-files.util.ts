import type { DiffFile, DiffLine, HunkTag, ReviewGuide } from '../../../../../shared/api';

/** The view's left column: the file tree, the guide, or the reviewer's own review. */
export type ReviewTab = 'files' | 'guide' | 'review';

/** The tab a ?view= opens (?view=guide also comes from links to the old guided review); anything else is the files. */
export function tabOf(view: string | null | undefined): ReviewTab { return view === 'guide' || view === 'review' ? view : 'files'; }

/** Strongest first: a file is what its most important hunk is. */
const TAGS: HunkTag[] = ['core', 'supporting', 'test', 'generated', 'formatting'];

const GENERATED = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|packages\.lock\.json|composer\.lock|Cargo\.lock|poetry\.lock|uv\.lock|Gemfile\.lock|go\.sum|\.terraform\.lock\.hcl)$/i,
  /\.(g|generated|designer)\.[a-z]+$/i,
  /\.min\.(js|css)$/i,
  /\.snap$/i,
  /(^|\/)(nswag|__snapshots__|__generated__)\//i,
];
const TEST = [/\.(spec|test)\.[a-z]+$/i, /Tests?\.cs$/, /_test\.(go|py)$/, /(^|\/)test_[^/]+\.py$/, /(^|\/)(tests?|__tests__)\//i];

/** What a file is, as far as its path alone says for certain; null when it doesn't. */
export function pathTag(path: string): 'generated' | 'test' | null {
  if (GENERATED.some((r) => r.test(path))) return 'generated';
  return TEST.some((r) => r.test(path)) ? 'test' : null;
}

/**
 * A file's tag: the strongest of its hunks' in the guide (a hunk the guide leaves out is
 * supporting), so one hand-written hunk keeps a file from counting as generated. Without a
 * guide, or for a file with no hunks, what its path says. A lockfile or generated client stays
 * generated unless the guide calls some of it core: guides leave out hunks of long diffs.
 */
export function fileTag(f: Pick<DiffFile, 'path' | 'hunks'>, guide: Pick<ReviewGuide, 'tags'> | null): HunkTag | null {
  const path = pathTag(f.path);
  if (!guide || !f.hunks.length) return path;
  const has = new Set(f.hunks.map((h) => guide.tags[h.id] || 'supporting'));
  if (path === 'generated' && !has.has('core')) return path;
  return TAGS.find((t) => has.has(t)) ?? null;
}

/** A row of the file tree: a folder (several levels joined when each holds only the next) or a file. */
export interface TreeRow { kind: 'dir' | 'file'; depth: number; name: string; path: string; file: DiffFile | null }

interface Dir { dirs: Map<string, Dir>; files: DiffFile[] }

/** The files as a tree's rows, top to bottom: folders before files, both by name. The diff shows the files in this order. */
export function treeRows(files: DiffFile[]): TreeRow[] {
  const root: Dir = { dirs: new Map(), files: [] };
  for (const f of files) {
    let d = root;
    for (const part of f.path.split('/').slice(0, -1)) {
      let next = d.dirs.get(part);
      if (!next) d.dirs.set(part, next = { dirs: new Map(), files: [] });
      d = next;
    }
    d.files.push(f);
  }
  const rows: TreeRow[] = [];
  const walk = (d: Dir, depth: number, at: string): void => {
    for (const [first, child] of [...d.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      let name = first, dir = child;
      while (!dir.files.length && dir.dirs.size === 1) { const [n, only] = [...dir.dirs][0]; name += '/' + n; dir = only; }
      rows.push({ kind: 'dir', depth, name, path: at + name, file: null });
      walk(dir, depth + 1, at + name + '/');
    }
    for (const f of [...d.files].sort((a, b) => a.path.localeCompare(b.path))) rows.push({ kind: 'file', depth, name: f.path.split('/').pop()!, path: f.path, file: f });
  };
  walk(root, 0, '');
  return rows;
}

/** About how many lines a diff opens with: drawing many more makes the page slow. */
export const OPEN_LINES = 3_000;

/** The files that start closed because the diff is too big to open all of it: in order, each one that no longer fits. */
export function tooMany(files: DiffFile[], closed: (path: string) => boolean, max = OPEN_LINES): Set<string> {
  let left = max;
  const out = new Set<string>();
  for (const f of files) {
    if (closed(f.path)) continue;
    const n = f.hunks.reduce((sum, h) => sum + h.lines.length, 0);
    if (n > left) out.add(f.path); else left -= n;
  }
  return out;
}

/** A short hash of a text (cyrb53: 53 bits, plenty to tell two versions of one file's diff apart). */
function hash(s: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/**
 * What a "viewed" tick is for: this file's change as shown. The same after a commit that doesn't
 * change it (line numbers don't count: another change above only moves them). When the diff
 * can't show all of the change (a binary file, one cut off in a too big diff, only a mode), the
 * commit counts too, so any new commit asks for another look.
 */
export function fingerprint(f: DiffFile, sha: string): string {
  let add = 0, del = 0;
  for (const h of f.hunks) for (const l of h.lines) { if (l.t === '+') add++; else if (l.t === '-') del++; }
  const partial = f.binary || add < f.additions || del < f.deletions || (!f.hunks.length && f.status === 'modified');
  return hash(JSON.stringify([f.status, f.oldPath, partial ? sha : '', f.hunks.map((h) => h.lines.map((l) => l.t + l.text))]));
}

/** Where a PR's viewed files are kept in this browser: path → the fingerprint ticked. */
export function viewedKey(repo: string, n: number): string { return `natterjack.review-viewed.${repo}#${n}`; }

/** The stored ticks; anything that isn't one is dropped. */
export function parseViewed(raw: string | null): Record<string, string> {
  try {
    const m = JSON.parse(raw || '{}');
    return m && typeof m === 'object' && !Array.isArray(m) ? Object.fromEntries(Object.entries(m).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
  } catch { return {}; }
}

/** The files whose tick is for the change now shown. */
export function viewedNow(ticks: Record<string, string>, prints: Map<string, string>): Set<string> {
  return new Set([...prints].filter(([path, print]) => Object.hasOwn(ticks, path) && ticks[path] === print).map(([path]) => path));
}

/** The stored value with a file ticked (its fingerprint) or un-ticked (null). */
export function withViewed(raw: string | null, path: string, print: string | null): string {
  const m = new Map(Object.entries(parseViewed(raw)));
  if (print) m.set(path, print); else m.delete(path);
  return JSON.stringify(Object.fromEntries(m));
}

/** A row of a hunk: the index in its lines of the left (old) and right (new) one, null where a side is empty. */
export interface DiffRow { left: number | null; right: number | null }

/** Each line on a row of its own; an unchanged line is both sides. */
export function unifiedRows(lines: DiffLine[]): DiffRow[] {
  return lines.map((l, i) => ({ left: l.t === '+' ? null : i, right: l.t === '-' ? null : i }));
}

/** Old and new side by side: a run of removed lines beside the run of added ones that replaces it, the longer one with blanks beside it. */
export function splitRows(lines: DiffLine[]): DiffRow[] {
  const rows: DiffRow[] = [];
  let del: number[] = [], add: number[] = [];
  const flush = (): void => {
    for (let i = 0; i < Math.max(del.length, add.length); i++) rows.push({ left: del[i] ?? null, right: add[i] ?? null });
    del = []; add = [];
  };
  lines.forEach((l, i) => {
    if (l.t === '+') { add.push(i); return; }
    if (add.length || l.t === ' ') flush();
    if (l.t === '-') del.push(i); else rows.push({ left: i, right: i });
  });
  flush();
  return rows;
}

/** The PRs before and after one in the list shown. One no longer in it (just merged or approved, say) has the first as its next. */
export function neighbours<T>(rows: T[], key: (r: T) => string, current: string | null): { prev: T | null; next: T | null } {
  const i = rows.findIndex((r) => key(r) === current);
  return { prev: i > 0 ? rows[i - 1] : null, next: rows[i + 1] ?? null };
}
