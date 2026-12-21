import { ChangeDetectionStrategy, Component, type ElementRef, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { AgentFinding, ReviewEvent, ReviewPrDetail, ReviewSubmitted } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { placeOf } from './agent-review.util';
import { ReviewDraftsService } from './review-drafts.service';
import type { DraftComment } from './review-guide.util';
import { type FindingPick, MAX_COMMENTS, reviewPayload, sentLabel, splitAtLimit, staleCount, submitBlock, verdictsFor } from './your-review.util';

/**
 * The reviewer's review of an open PR, posted to GitHub as one review: their draft line comments
 * (written in Guided review), the agent findings they picked, an overall comment and a verdict
 * (comment, approve or request changes). Drafts or findings from an older commit wait until the
 * reviewer has checked them. Shown by ReviewActionsComponent, in the detail panel and in Guided review.
 */
@Component({
  selector: 'dash-your-review',
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="yours" #box tabindex="-1" aria-label="Your review">
      <h3>Your review</h3>
      @if (!drafts().length && !picks().length) {
        <p class="faint">Comment on lines in {{ guided() ? 'the diff' : 'Guided review' }}, or pick an agent's findings: they're posted together with your overall comment and verdict.</p>
      }
      @if (drafts().length) {
        <h4>Line comments <span class="n">{{ drafts().length }}</span></h4>
        <ul>
          @for (c of drafts(); track $index) {
            <li>
              <div class="where"><span class="mono">{{ c.path }}:{{ c.line }}</span>@if (c.sha !== d().sha) { <span class="tag amber">older commit</span> }</div>
              <p>{{ c.body }}</p>
              <button class="linkish" type="button" (click)="removeDraft(c)" [disabled]="sending()">Remove</button>
            </li>
          }
        </ul>
      }
      @if (picks().length) {
        <h4>Agent findings <span class="n">{{ picks().length }}</span></h4>
        <ul>
          @for (p of picks(); track p.finding.id) {
            <li>
              <div class="where"><span class="mono">{{ place(p.finding) || 'The whole PR' }}</span>@if (isStale(p)) { <span class="tag amber">older commit</span> }</div>
              <p><b>{{ p.finding.title }}</b> {{ p.text }}</p>
              <button class="linkish" type="button" (click)="unpick.emit(p)" [disabled]="sending()">Untick</button>
            </li>
          }
        </ul>
      }
      @if (stale().drafts; as n) {
        <p class="warn">{{ n }} line {{ n === 1 ? 'comment was' : 'comments were' }} written on an older commit: {{ n === 1 ? 'its line' : 'their lines' }} may have moved.
          @if (guided()) { Check them in the diff, then <button class="btn sm" type="button" (click)="keepDrafts()" [disabled]="sending()">Keep them for this commit</button> }
          @else { <a [routerLink]="[]" [queryParams]="{ view: 'guide' }" queryParamsHandling="merge">Check them in Guided review</a>. }
        </p>
      }
      @if (stale().findings; as n) {
        <p class="warn">{{ n }} agent {{ n === 1 ? 'finding is' : 'findings are' }} from a review of an older commit. Check {{ n === 1 ? 'it still applies' : 'they still apply' }}, then
          <button class="btn sm" type="button" (click)="keepFindings()" [disabled]="sending()">Keep them for this commit</button> or untick them.
        </p>
      }

      <label class="lbl" [for]="textId">{{ verdict() === 'REQUEST_CHANGES' ? 'What needs to change' : 'Overall comment (optional)' }}</label>
      <textarea [id]="textId" rows="3" [ngModel]="text()" (ngModelChange)="text.set($event)" [disabled]="sending()"></textarea>
      @if (verdicts().length > 1) {
        <div class="verdicts" role="radiogroup" aria-label="Verdict">
          @for (v of verdicts(); track v.id) {
            <label><input type="radio" [name]="textId + '-verdict'" [checked]="verdict() === v.id" (change)="event.set(v.id)" [disabled]="sending()" /> {{ v.label }}</label>
          }
        </div>
      }
      @if (split().left; as l) {
        <p class="faint">A review takes at most {{ max }} line comments: the first {{ max }} go now (line comments first), and {{ l }} {{ l === 1 ? 'stays' : 'stay' }} for your next review.</p>
      }
      <div class="btns">
        <button class="btn sm" type="button" [class.primary]="verdict() !== 'REQUEST_CHANGES'" [class.danger]="verdict() === 'REQUEST_CHANGES'" (click)="submit()" [disabled]="!!block()" [title]="block() || ''">{{ sending() ? 'Sending…' : 'Submit review' }}</button>
        @if (block(); as b) { @if (!sending()) { <span class="faint">{{ b }}</span> } }
        @else { <span class="faint">Posted as you, on GitHub.</span> }
      </div>
      @if (err()) { <p class="err-note">Couldn't post: {{ err() }}</p> }
      @if (done(); as r) { <p class="ok">{{ sent(r) }} @if (r.url) { <a [href]="r.url" target="_blank" rel="noopener">View</a> }</p> }
    </section>
  `,
  styles: [`
    .yours { display: flex; flex-direction: column; gap: 6px; outline: none; }
    h3 { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--ink-faint); font-weight: 600; }
    h4 { margin: 4px 0 0; font-size: 13px; color: var(--ink); }
    h4 .n { font-family: var(--font-mono); font-size: 11px; color: var(--ink-faint); margin-left: 4px; }
    p { margin: 0; font-size: 13px; line-height: 1.5; }
    .faint { color: var(--ink-faint); }
    .ok { color: var(--green); }
    .warn { color: var(--yellow); font-size: 12.5px; }
    .mono { font-family: var(--font-mono); }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    li { display: flex; flex-direction: column; gap: 2px; padding: 6px 10px; border: 1px solid var(--line-soft); border-radius: 8px; }
    li p { color: var(--ink-soft); white-space: pre-wrap; overflow-wrap: anywhere; }
    li .linkish { align-self: flex-start; }
    .where { font-size: 11.5px; color: var(--ink-soft); display: flex; flex-wrap: wrap; align-items: center; gap: 6px; overflow-wrap: anywhere; }
    .lbl { font-size: 12.5px; color: var(--ink-soft); margin-top: 4px; }
    textarea { font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; resize: vertical; }
    .verdicts { display: flex; flex-wrap: wrap; gap: 14px; font-size: 13px; }
    .verdicts label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
    .btns { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .btns .faint { font-size: 12px; }
  `],
})
export class YourReviewComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ReviewDraftsService);
  readonly repo = input.required<string>();
  readonly number = input.required<number>();
  /** The PR as last read: the review is bound to its commit. */
  readonly d = input.required<ReviewPrDetail>({ alias: 'detail' });
  /** The person opened it: only a comment, no approval or request for changes. */
  readonly mine = input(false);
  /** Why submitting waits (e.g. the diff shown isn't this commit's yet); null when it doesn't. */
  readonly hold = input<string | null>(null);
  /** Shown in Guided review, where drafts from an older commit can be checked against the diff. */
  readonly guided = input(false);
  /** The agent findings picked and not posted yet. */
  readonly picks = input<FindingPick[]>([]);
  /** The review is on GitHub, with these findings. */
  readonly submitted = output<FindingPick[]>();
  /** The reviewer unticked a finding here. */
  readonly unpick = output<FindingPick>();

  private static seq = 0;
  readonly textId = `your-review-${++YourReviewComponent.seq}`;
  readonly max = MAX_COMMENTS;
  private readonly box = viewChild.required<ElementRef<HTMLElement>>('box');
  readonly drafts = computed(() => this.store.drafts(this.repo(), this.number())());
  readonly event = signal<ReviewEvent>('COMMENT');
  readonly text = signal('');
  readonly sending = signal(false);
  readonly err = signal<string | null>(null);
  readonly done = signal<ReviewSubmitted | null>(null);
  /** Findings from an older commit's agent review the reviewer kept: that review's commit, and the head they were kept for. */
  private readonly keptFindings = signal<{ sha: string; head: string } | null>(null);
  /** Bumped per PR and commit, so an answer for the previous one is dropped. */
  private gen = 0;
  private shownPr = '';

  readonly verdicts = computed(() => verdictsFor(this.mine()));
  /** On their own PR, the review is a comment whatever was picked before. */
  readonly verdict = computed<ReviewEvent>(() => (this.mine() ? 'COMMENT' : this.event()));
  /** The picks, with the ones kept for this commit counted as this commit's. */
  private readonly checkedPicks = computed(() => {
    const k = this.keptFindings(), head = this.d().sha;
    return this.picks().map((p) => (k && k.head === head && k.sha === p.sha ? { ...p, sha: head } : p));
  });
  readonly stale = computed(() => staleCount(this.drafts(), this.checkedPicks(), this.d().sha));
  readonly split = computed(() => splitAtLimit(this.drafts(), this.checkedPicks()));
  readonly block = computed(() => {
    const s = this.split(), st = this.stale();
    return submitBlock({ event: this.verdict(), text: this.text(), comments: s.drafts.length + s.picks.length, stale: st.drafts + st.findings, hold: this.hold(), sending: this.sending(), mine: this.mine() });
  });

  /** The commit alone: a re-read of the same commit (checks, reviews, the summary) is a new detail object, not a new commit. */
  private readonly sha = computed(() => this.d().sha);

  constructor() {
    // Another PR or a new commit: start clean, so a verdict can't land on code it wasn't picked for.
    // The overall text stays for a new commit of the same PR. A request for the previous one may
    // still be out; its finally won't clear these.
    effect(() => {
      const pr = `${this.repo()}#${this.number()}`;
      this.sha();
      untracked(() => {
        this.gen++;
        if (pr !== this.shownPr) { this.text.set(''); this.shownPr = pr; }
        this.event.set('COMMENT');
        this.err.set(null);
        this.done.set(null);
        this.sending.set(false);
      });
    });
  }

  place(f: AgentFinding): string { return placeOf(f); }
  sent(r: ReviewSubmitted): string { return sentLabel(r); }
  isStale(p: FindingPick): boolean { return !this.checkedPicks().some((c) => c.finding === p.finding && c.sha === this.d().sha); }
  removeDraft(c: DraftComment): void { this.store.remove(this.repo(), this.number(), [c]); }
  /** The reviewer checked the older drafts against this commit's diff: they're for this commit now. */
  keepDrafts(): void { this.store.keepFor(this.repo(), this.number(), this.d().sha); }
  /** The reviewer checked the older review's findings still apply to this commit. */
  keepFindings(): void {
    const old = this.picks().find((p) => p.sha !== this.d().sha);
    if (old) this.keptFindings.set({ sha: old.sha, head: this.d().sha });
  }

  /** Scrolls the panel into view and puts the cursor in the overall comment. */
  focus(): void {
    const el = this.box().nativeElement;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    (el.querySelector('textarea') as HTMLTextAreaElement | null)?.focus({ preventScroll: true });
  }

  async submit(): Promise<void> {
    if (this.block()) return;
    const gen = this.gen, repo = this.repo(), n = this.number();
    const { drafts, picks } = this.split();
    this.sending.set(true);
    this.err.set(null);
    this.done.set(null);
    try {
      const done = await this.api.post<ReviewSubmitted>('/api/reviews/submit', { repo, number: n, sha: this.d().sha, ...reviewPayload(drafts, picks, this.text(), this.verdict()) });
      // They're on GitHub now, even if the page has moved on: the drafts are dropped from the PR they
      // were sent to, and the findings marked posted (the agent review ignores ones it no longer shows).
      this.store.remove(repo, n, drafts);
      this.submitted.emit(picks);
      if (gen !== this.gen) return;
      this.done.set(done);
      this.text.set('');
      this.event.set('COMMENT');
      this.keptFindings.set(null);
    } catch (e) {
      if (gen === this.gen) this.err.set((e as Error).message);
    } finally {
      if (gen === this.gen) this.sending.set(false);
    }
  }
}
