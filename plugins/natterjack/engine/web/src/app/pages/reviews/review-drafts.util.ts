import type { DraftComment } from './review-guide.util';

/** A PR's drafts as saved in this browser (draftsKey): entries that aren't a line comment are dropped. */
export function parseDrafts(raw: string | null): DraftComment[] {
  try {
    const d = JSON.parse(raw || '[]');
    return Array.isArray(d) ? d.filter((x) => x && typeof x.path === 'string' && Number.isInteger(x.line) && typeof x.body === 'string') : [];
  } catch { return []; }
}

/**
 * The drafts left once `sent` were posted: one copy removed per draft sent, matched by file, line
 * and text (not by object or commit: the list may have been re-read, or kept for a new commit, meanwhile).
 */
export function withoutSent(all: DraftComment[], sent: DraftComment[]): DraftComment[] {
  const same = (a: DraftComment, b: DraftComment) => a.path === b.path && a.line === b.line && a.body === b.body;
  const left = [...all];
  for (const s of sent) {
    const i = left.findIndex((d) => same(d, s));
    if (i >= 0) left.splice(i, 1);
  }
  return left;
}
