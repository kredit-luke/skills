import type { DiffFile, DiffLine, ReviewThread, ReviewThreadComment, ReviewThreads, ReviewThreadState } from '../../../../../shared/api';

/**
 * The threads to show against the diff on screen. Their line numbers are for the head commit they
 * were read at: after a push, the old diff can still be on screen (or the threads be older than the
 * new diff), and the lines wouldn't match. Then none show until both are for the same commit.
 */
export function threadsForDiff(diff: { sha: string } | null, t: ReviewThreads | null): ReviewThread[] {
  if (!diff || !t) return [];
  return t.head && t.head !== diff.sha ? [] : t.threads;
}

/** How many threads threadsForDiff hides because they were read at another commit than the diff's (the page says so). */
export function threadsWaiting(diff: { sha: string } | null, t: ReviewThreads | null): number {
  return diff && t?.head && t.head !== diff.sha ? t.threads.length : 0;
}

/** Where the review threads go: on a row of the diff (by rowKey), or in the list above it. */
export interface PlacedThreads { at: Map<string, ReviewThread[]>; elsewhere: ReviewThread[] }

/** A diff row's key: its file and both of its line numbers (one pair is one row of a file). */
export function rowKey(path: string, l: Pick<DiffLine, 'old' | 'new'>): string {
  return `${path}\u0000${l.old ?? ''}\u0000${l.new ?? ''}`;
}

/**
 * Puts each thread on the row it's about. A new-side (RIGHT) thread goes on the row with that new
 * line; an old-side (LEFT) one on the row with that old line, a deleted row before a context row.
 * A multi-line thread goes on its last line. Outdated threads (no line), threads on a whole file,
 * and threads whose row isn't shown (a truncated diff, a file not in it) go elsewhere, by path
 * then the line they were written on.
 */
export function placeThreads(files: DiffFile[], threads: ReviewThread[]): PlacedThreads {
  const at = new Map<string, ReviewThread[]>();
  const elsewhere: ReviewThread[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const t of threads) {
    const file = t.subject === 'LINE' && t.line != null ? byPath.get(t.path) : undefined;
    const row = file ? findRow(file, t.side, t.line!) : null;
    if (!row) { elsewhere.push(t); continue; }
    const k = rowKey(t.path, row);
    const list = at.get(k);
    if (list) list.push(t); else at.set(k, [t]);
  }
  elsewhere.sort((a, b) => a.path.localeCompare(b.path) || (a.originalLine ?? 0) - (b.originalLine ?? 0));
  return { at, elsewhere };
}

function findRow(file: DiffFile, side: 'LEFT' | 'RIGHT', line: number): DiffLine | null {
  let context: DiffLine | null = null;
  for (const h of file.hunks) {
    for (const l of h.lines) {
      if (side === 'RIGHT') { if (l.new === line) return l; continue; }
      if (l.old !== line) continue;
      if (l.t === '-') return l;
      context ??= l;
    }
  }
  return context;
}

/** What the thread's toggle button does for this person: GitHub's viewerCan* decide; null: no button. */
export function toggleAction(t: Pick<ReviewThread, 'isResolved' | 'canResolve' | 'canUnresolve'>): 'resolve' | 'reopen' | null {
  if (t.isResolved) return t.canUnresolve ? 'reopen' : null;
  return t.canResolve ? 'resolve' : null;
}

/** The thread with a reply added (replacing the comment `replaceId`, the optimistic copy); a comment already there isn't added twice. */
export function withReply(t: ReviewThread, c: ReviewThreadComment, replaceId?: string): ReviewThread {
  const rest = t.comments.filter((x) => x.id !== replaceId);
  return { ...t, comments: rest.some((x) => x.id === c.id) ? rest : [...rest, c] };
}

/** The thread with its new resolved state and what the person may do now. */
export function withState(t: ReviewThread, s: ReviewThreadState): ReviewThread {
  return { ...t, isResolved: s.isResolved, resolvedBy: s.resolvedBy, canResolve: s.canResolve, canUnresolve: s.canUnresolve };
}

/** Where a thread was written: "src/a.ts:40", "src/a.ts:38-40", or the file alone. */
export function lineLabel(t: Pick<ReviewThread, 'path' | 'originalLine' | 'originalStartLine'>): string {
  if (t.originalLine == null) return t.path;
  const start = t.originalStartLine != null && t.originalStartLine !== t.originalLine ? `${t.originalStartLine}-` : '';
  return `${t.path}:${start}${t.originalLine}`;
}

/** What of a comment is shown (GitHub allows 65,536 characters); the rest is on GitHub. */
export const BODY_SHOWN = 20_000;

/**
 * A comment's markdown made safe to render: complete HTML comments go (bots hide state in big
 * ones), and images become plain links, so a comment can't make the page fetch from somewhere.
 * Code (fences, inline spans) is left as written, and a lone `<!--` stays (shown as text).
 * One pass, linear in the length: bodies are written by anyone who can comment on the PR, and a
 * crafted one mustn't hang the page. Past BODY_SHOWN characters it's cut, with a note.
 */
export function cleanBody(body: string): string {
  const full = String(body || '');
  const s = full.length > BODY_SHOWN ? full.slice(0, BODY_SHOWN) : full;
  let out = '', i = 0, closes = true;
  while (i < s.length) {
    const fence = s.startsWith('```', i) ? '```' : s.startsWith('~~~', i) ? '~~~' : null;
    if (fence) {
      const e = s.indexOf(fence, i + 3);
      const end = e < 0 ? s.length : e + 3;
      out += s.slice(i, end); i = end; continue;
    }
    if (s[i] === '`') {
      const e = s.indexOf('`', i + 1), nl = s.indexOf('\n', i + 1);
      if (e > 0 && (nl < 0 || e < nl)) { out += s.slice(i, e + 1); i = e + 1; continue; }
    } else if (closes && s.startsWith('<!--', i)) {
      const e = s.indexOf('-->', i + 4);
      if (e >= 0) { i = e + 3; continue; }
      closes = false; // no "-->" after here: no later "<!--" closes either
    } else if (s[i] === '!' && s[i + 1] === '[') {
      out += s[i + 2] === ']' ? '[image' : '['; i += 2; continue;
    }
    out += s[i]; i++;
  }
  out = out.trim();
  return s === full ? out : `${out}\n\n(Cut at ${BODY_SHOWN.toLocaleString('en-US')} characters: the rest is on GitHub.)`;
}
