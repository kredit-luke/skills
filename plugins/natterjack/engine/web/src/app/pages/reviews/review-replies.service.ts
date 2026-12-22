import { Injectable, type WritableSignal, signal } from '@angular/core';

/** A reply being written in a review thread: its text, whether its box is open, and how sending it goes. */
export interface ReplyDraft { text: WritableSignal<string>; replying: WritableSignal<boolean>; sending: WritableSignal<boolean>; err: WritableSignal<string | null> }

/**
 * Replies being written or sent, by thread, until the page is reloaded. They outlive the thread
 * on screen, which goes when its file is closed or the diff's layout changes: a reply that then
 * fails still says so, and isn't sent twice.
 */
@Injectable({ providedIn: 'root' })
export class ReviewRepliesService {
  private readonly drafts = new Map<string, ReplyDraft>();
  /** Counts the changes that ended after their thread went from the screen: the page reads the threads again on each. */
  readonly settled = signal(0);

  for(threadId: string): ReplyDraft {
    let d = this.drafts.get(threadId);
    if (!d) this.drafts.set(threadId, d = { text: signal(''), replying: signal(false), sending: signal(false), err: signal<string | null>(null) });
    return d;
  }
}
