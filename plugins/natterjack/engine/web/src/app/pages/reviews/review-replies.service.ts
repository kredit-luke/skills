import { Injectable, type WritableSignal, signal } from '@angular/core';

/** A reply being written in a review thread: its text, and whether its box is open. */
export interface ReplyDraft { text: WritableSignal<string>; replying: WritableSignal<boolean> }

/**
 * Replies not sent yet, by thread, until the page is reloaded. They outlive the thread on
 * screen, which goes when its file is closed or the diff's layout changes.
 */
@Injectable({ providedIn: 'root' })
export class ReviewRepliesService {
  private readonly drafts = new Map<string, ReplyDraft>();

  for(threadId: string): ReplyDraft {
    let d = this.drafts.get(threadId);
    if (!d) this.drafts.set(threadId, d = { text: signal(''), replying: signal(false) });
    return d;
  }
}
