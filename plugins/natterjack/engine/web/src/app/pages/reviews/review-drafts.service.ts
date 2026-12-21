import { Injectable, type Signal, type WritableSignal, signal } from '@angular/core';
import { parseDrafts, withoutSent } from './review-drafts.util';
import { type DraftComment, draftsKey } from './review-guide.util';

/**
 * Each PR's draft line comments, kept in this browser until they're posted: Guided review writes
 * them (a line's "Add to review"), the Your review panel lists and posts them.
 */
@Injectable({ providedIn: 'root' })
export class ReviewDraftsService {
  private readonly byPr = new Map<string, WritableSignal<DraftComment[]>>();

  /** A PR's drafts, read from this browser the first time they're asked for. */
  drafts(repo: string, n: number): Signal<DraftComment[]> { return this.slot(repo, n).asReadonly(); }

  /** Reads a PR's drafts from this browser again (another tab may have changed them). */
  reload(repo: string, n: number): void { this.slot(repo, n).set(this.read(repo, n)); }

  save(repo: string, n: number, d: DraftComment[]): void {
    this.slot(repo, n).set(d);
    try { localStorage.setItem(draftsKey(repo, n), JSON.stringify(d)); } catch {}
  }

  /** Drops the drafts that were posted. */
  remove(repo: string, n: number, sent: DraftComment[]): void { this.save(repo, n, withoutSent(this.slot(repo, n)(), sent)); }

  /** The reviewer checked the older drafts against this commit's diff: they're for this commit now. */
  keepFor(repo: string, n: number, sha: string): void { this.save(repo, n, this.slot(repo, n)().map((d) => ({ ...d, sha }))); }

  clear(repo: string, n: number): void { this.save(repo, n, []); }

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
