import { Injectable, type Signal, type WritableSignal, signal } from '@angular/core';
import { parseDrafts, withoutSent } from './review-drafts.util';
import { type DraftComment, draftsKey } from './review-guide.util';

/**
 * Each PR's draft line comments, kept in this browser until they're posted: Guided review writes
 * them (a line's "Add to review"), the Your review panel lists and posts them. Every change starts
 * from what's stored now, and another tab's changes show here (the storage event), so a draft
 * posted or removed in one tab can't come back from another.
 */
@Injectable({ providedIn: 'root' })
export class ReviewDraftsService {
  private readonly byPr = new Map<string, WritableSignal<DraftComment[]>>();

  constructor() {
    try {
      window.addEventListener('storage', (e) => {
        const s = e.key ? this.byPr.get(e.key) : null;
        if (s) s.set(parseDrafts(e.newValue));
      });
    } catch { /* no window (tests) */ }
  }

  /** A PR's drafts, read from this browser the first time they're asked for. */
  drafts(repo: string, n: number): Signal<DraftComment[]> { return this.slot(repo, n).asReadonly(); }

  /** Reads a PR's drafts from this browser again. */
  reload(repo: string, n: number): void { this.slot(repo, n).set(this.read(repo, n)); }

  add(repo: string, n: number, d: DraftComment): void { this.write(repo, n, [...this.read(repo, n), d]); }

  /** Drops these drafts (posted, or removed by the reviewer): one stored copy each, matched by content. */
  remove(repo: string, n: number, gone: DraftComment[]): void { this.write(repo, n, withoutSent(this.read(repo, n), gone)); }

  /** The reviewer checked the older drafts against this commit's diff: they're for this commit now. */
  keepFor(repo: string, n: number, sha: string): void { this.write(repo, n, this.read(repo, n).map((d) => ({ ...d, sha }))); }

  clear(repo: string, n: number): void { this.write(repo, n, []); }

  private write(repo: string, n: number, d: DraftComment[]): void {
    this.slot(repo, n).set(d);
    try { localStorage.setItem(draftsKey(repo, n), JSON.stringify(d)); } catch {}
  }

  private slot(repo: string, n: number): WritableSignal<DraftComment[]> {
    const k = draftsKey(repo, n);
    let s = this.byPr.get(k);
    if (!s) { s = signal(this.read(repo, n)); this.byPr.set(k, s); }
    return s;
  }

  private read(repo: string, n: number): DraftComment[] {
    try { return parseDrafts(localStorage.getItem(draftsKey(repo, n))); } catch { return []; }
  }
}
