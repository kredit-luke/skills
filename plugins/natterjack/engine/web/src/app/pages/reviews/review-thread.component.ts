import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { ReviewThread, ReviewThreadComment, ReviewThreadState } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { MdPipe } from '../../core/md.pipe';
import { TrustedHtmlPipe } from '../../core/trusted-html.pipe';
import { relTime } from '../../core/util';
import { cleanBody, toggleAction, withReply, withState } from './review-threads.util';

/**
 * One GitHub review thread under its line of the guided review's diff: its comments in order,
 * a reply box, and Resolve / Reopen when GitHub lets the person (the PR's author, or write
 * access). A resolved thread shows as one line until opened. Comment bodies are untrusted: they
 * go through cleanBody and the escaped markdown renderer, never GitHub's HTML.
 */
@Component({
  selector: 'dash-review-thread',
  imports: [FormsModule, MdPipe, TrustedHtmlPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let t = local();
    @if (t.isResolved && !open()) {
      <button class="sum" type="button" (click)="open.set(true)" aria-expanded="false">
        <span class="tag good">Resolved</span>
        <span>{{ t.resolvedBy ? 'Resolved by ' + t.resolvedBy : 'Resolved' }} · {{ t.comments.length }} {{ t.comments.length === 1 ? 'comment' : 'comments' }}</span>
        @if (t.comments[0]; as c) { <span class="faint ex">{{ c.author }}: {{ firstExcerpt() }}</span> }
      </button>
    } @else {
      <div class="thr" [class.resolved]="t.isResolved">
        @if (t.isResolved) {
          <button class="sum" type="button" (click)="open.set(false)" aria-expanded="true">
            <span class="tag good">Resolved</span><span>{{ t.resolvedBy ? 'Resolved by ' + t.resolvedBy : 'Resolved' }}</span><span class="faint">· hide</span>
          </button>
        }
        @for (c of t.comments; track c.id) {
          <div class="c">
            <div class="by">
              <b>{{ c.author }}</b>
              @if (c.authorIsBot) { <span class="tag">bot</span> }
              @if (c.url) { <a class="faint" [href]="c.url" target="_blank" rel="noopener" title="Open on GitHub">{{ ago(c.createdAt) }}</a> }
              @else { <span class="faint">{{ c.id.startsWith('local-') ? 'sending…' : ago(c.createdAt) }}</span> }
              @if (t.isOutdated && $first) { <span class="tag amber" title="The code this was written on has changed since">outdated</span> }
            </div>
            <div class="md tight body" [innerHTML]="cleaned().get(c.id) | md | trustedHtml"></div>
            @if (c.pending) { <p class="pend">Pending: submit your review on GitHub to publish it.</p> }
          </div>
        }
        @if (err()) { <div class="err-note">{{ err() }}</div> }
        @if (replying()) {
          <div class="composer">
            <textarea rows="3" [ngModel]="text()" (ngModelChange)="text.set($event)" placeholder="Reply… (Ctrl+Enter sends)" aria-label="Reply"
              (keydown.control.enter)="send()" (keydown.meta.enter)="send()"></textarea>
          </div>
        }
        <div class="btns">
          @if (t.canReply) {
            @if (replying()) {
              <button class="btn primary sm" type="button" (click)="send()" [disabled]="!text().trim() || sending()">{{ sending() ? 'Sending…' : 'Reply on GitHub' }}</button>
              <button class="linkish" type="button" (click)="replying.set(false)" [disabled]="sending()">Cancel</button>
            } @else {
              <button class="btn sm" type="button" (click)="replying.set(true)">Reply</button>
            }
          }
          @switch (action()) {
            @case ('resolve') { <button class="btn sm" type="button" (click)="toggle()" [disabled]="busy()">{{ busy() ? 'Resolving…' : 'Resolve' }}</button> }
            @case ('reopen') { <button class="btn sm" type="button" (click)="toggle()" [disabled]="busy()">{{ busy() ? 'Reopening…' : 'Reopen' }}</button> }
            @default { <span class="faint note">Only the author or someone with write access can resolve this.</span> }
          }
        </div>
      </div>
    }
  `,
  styles: [`
    :host { display: block; font-family: var(--font-body); font-size: 12.5px; white-space: normal; }
    .thr { border: 1px solid var(--line); border-radius: 8px; background: #fff; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
    .thr.resolved { opacity: .85; }
    .sum { all: unset; display: flex; align-items: center; gap: 8px; cursor: pointer; min-width: 0; font-size: 12.5px; }
    .sum:hover span:not(.tag) { text-decoration: underline; }
    .sum:focus-visible { outline: 2px solid var(--brand-700); outline-offset: 2px; border-radius: 4px; }
    .ex { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
    .c + .c { border-top: 1px solid var(--line-soft); padding-top: 8px; }
    .by { display: flex; align-items: center; gap: 6px; margin-bottom: 3px; }
    .by a { text-decoration: none; }
    .by a:hover { text-decoration: underline; }
    .body { font-size: 12.5px; }
    .pend { margin-top: 4px; color: var(--yellow); font-size: 12px; }
    .faint { color: var(--ink-faint); }
    .note { font-size: 12px; }
    .composer textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 12.5px; }
    .btns { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  `],
})
export class ReviewThreadComponent {
  private readonly api = inject(ApiService);
  readonly thread = input.required<ReviewThread>();
  readonly repo = input.required<string>();
  readonly number = input.required<number>();
  /** The person's login, for their reply while it's being sent. */
  readonly viewer = input<string | null>(null);
  /** A reply was posted or the thread resolved or reopened: the page reads the threads again. */
  readonly changed = output<void>();

  /** The thread as shown: the input, plus this person's reply and resolve until the page's next read. */
  readonly local = linkedSignal(() => this.thread());
  /** Open unless resolved; resolving collapses it, reopening opens it. A refresh of the same thread keeps it as it was. */
  readonly open = linkedSignal({ source: () => `${this.local().id}:${this.local().isResolved}`, computation: (k: string) => !k.endsWith(':true') });
  readonly action = computed(() => toggleAction(this.local()));
  readonly replying = signal(false);
  readonly text = signal('');
  readonly sending = signal(false);
  readonly busy = signal(false);
  readonly err = signal<string | null>(null);
  private seq = 0;

  /** Each comment's body made safe to render, worked out once per change of the thread (not on every redraw). */
  readonly cleaned = computed(() => new Map(this.local().comments.map((c) => [c.id, cleanBody(c.body)])));
  /** The first comment, on one line, for a collapsed thread. */
  readonly firstExcerpt = computed(() => {
    const first = this.local().comments[0];
    const s = (first ? this.cleaned().get(first.id) || '' : '').replace(/\s+/g, ' ');
    return s.length > 120 ? s.slice(0, 117) + '…' : s;
  });
  ago(at: string): string { return relTime(at); }

  /** Posts the reply; it shows at once and is taken back if GitHub refuses it. */
  async send(): Promise<void> {
    const body = this.text().trim();
    if (!body || this.sending()) return;
    const tempId = `local-${++this.seq}`;
    const mine: ReviewThreadComment = { id: tempId, author: this.viewer() || 'you', authorIsBot: false, body, createdAt: new Date().toISOString(), url: '', pending: false };
    this.local.update((t) => withReply(t, mine));
    this.text.set('');
    this.sending.set(true);
    this.err.set(null);
    try {
      const c = await this.api.post<ReviewThreadComment>('/api/reviews/thread/reply', { repo: this.repo(), number: this.number(), threadId: this.local().id, body });
      this.local.update((t) => withReply(t, c, tempId));
      this.replying.set(false);
      this.changed.emit();
    } catch (e) {
      this.local.update((t) => ({ ...t, comments: t.comments.filter((x) => x.id !== tempId) }));
      if (!this.text()) this.text.set(body);
      // A timeout can fail here after GitHub added the reply: the page reads the thread again, so it shows if it went through.
      this.err.set(`Couldn't confirm the reply: ${(e as Error).message}. If it appears in the thread in a moment, it was posted; don't send it again.`);
      this.changed.emit();
    } finally { this.sending.set(false); }
  }

  /** Resolves or reopens the thread on GitHub. */
  async toggle(): Promise<void> {
    const a = this.action();
    if (!a || this.busy()) return;
    this.busy.set(true);
    this.err.set(null);
    try {
      const s = await this.api.post<ReviewThreadState>('/api/reviews/thread/resolve', { repo: this.repo(), number: this.number(), threadId: this.local().id, resolved: a === 'resolve' });
      this.local.update((t) => withState(t, s));
      this.changed.emit();
    } catch (e) { this.err.set(`Couldn't ${a === 'resolve' ? 'resolve' : 'reopen'}: ${(e as Error).message}`); }
    finally { this.busy.set(false); }
  }
}
