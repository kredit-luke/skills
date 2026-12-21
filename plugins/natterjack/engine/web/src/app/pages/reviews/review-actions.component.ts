import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AgentId, MergeMethod, ReviewPrDetail } from '../../../../../shared/api';
import { usableAgents } from '../../core/agents';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { LaunchService } from '../../core/launch.service';
import { AgentReviewComponent } from './agent-review.component';
import { mergeBlock, mergeNote, methodLabel } from './reviews.util';
import { YourReviewComponent } from './your-review.component';
import type { FindingPick } from './your-review.util';

/**
 * What a reviewer can do with a pull request, shared by the detail panel and the guided review:
 * ask an agent for a review (its findings show below), write their review (line comments, picked
 * findings, an overall comment and a verdict, posted as one review), and merge.
 * Content projected in goes at the start of the button row; `[trail]` content at its end.
 */
@Component({
  selector: 'dash-review-actions',
  imports: [FormsModule, AgentReviewComponent, YourReviewComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="actions">
      <ng-content />
      <span class="ask">
        <button class="btn sm" type="button" (click)="askAgent()" [disabled]="agentBusy() || !agents().length" [title]="agents().length ? '' : 'No coding agent is installed and signed in.'">{{ agentBusy() ? 'Reviewing…' : agentDone() ? 'Review again' : 'Ask agent for review' }}</button>
        @if (agents().length > 1) {
          <select class="agent-sel" [ngModel]="agent()" (ngModelChange)="agentPick.set($event)" aria-label="Agent that reviews">
            @for (a of agents(); track a.id) { <option [value]="a.id">{{ a.label }}</option> }
          </select>
        }
      </span>
      <ng-content select="[trail]" />
    </div>

    @if (d().state === 'OPEN' || merged()) {
    <section class="merge">
      @if (merging()) {
        <div class="btns">
          @if (d().mergeMethods.length > 1) {
            <select class="agent-sel" [ngModel]="mergeMethod()" (ngModelChange)="mergeMethod.set($event)" aria-label="Merge method">
              @for (m of d().mergeMethods; track m) { <option [value]="m">{{ methodLabel(m) }}</option> }
            </select>
          }
          <button class="btn primary sm" type="button" (click)="merge()" [disabled]="sending() || !!hold()" [title]="hold() || ''">{{ sending() ? 'Merging…' : 'Confirm ' + methodLabel(mergeMethod()).toLowerCase() }}</button>
          <button class="btn ghost sm" type="button" (click)="merging.set(false)" [disabled]="sending()">Cancel</button>
        </div>
        <p class="faint">Merges commit <span class="mono">{{ d().sha.slice(0, 7) }}</span> into {{ d().base }} on GitHub{{ d().deletesBranch ? ', and GitHub deletes the branch' : '' }}.@if (mergeNote(); as n) { {{ ' ' + n }} }</p>
      } @else if (!merged()) {
        <div class="btns">
          <button class="btn sm" type="button" (click)="startMerge()" [disabled]="!!hold() || !!mergeBlock()" [title]="hold() || mergeBlock() || ''">Merge…</button>
          @if (hold() || mergeBlock(); as b) { <span class="faint">{{ b }}</span> }
        </div>
      }
      @if (mergeErr()) { <p class="err-note">{{ mergeErr() }}</p> }
      @if (merged()) { <p class="ok">Merged into {{ d().base }}. <a [href]="d().url" target="_blank" rel="noopener">View on GitHub</a></p> }
    </section>
    }

    @if (d().state === 'OPEN' && !merged()) {
      <dash-your-review [repo]="repo()" [number]="number()" [detail]="d()" [mine]="mine()" [hold]="hold()" [guided]="guided()" [picks]="picks()" (submitted)="reviewed($event)" (unpick)="agentReview()?.unpick($event)" />
    }

    <dash-agent-review [repo]="repo()" [number]="number()" [sha]="d().sha" />
  `,
  styles: [`
    :host { display: flex; flex-direction: column; gap: 14px; }
    .mono { font-family: var(--font-mono); }
    .faint { color: var(--ink-faint); }
    .actions, .merge .btns { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .ask { display: inline-flex; align-items: center; gap: 6px; }
    .agent-sel { font: inherit; font-size: 12.5px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: #fff; color: var(--ink); }
    .merge { display: flex; flex-direction: column; gap: 6px; }
    .merge p { margin: 0; font-size: 13px; }
    .ok { color: var(--green); }
  `],
})
export class ReviewActionsComponent {
  private readonly api = inject(ApiService);
  private readonly data = inject(DataService);
  private readonly launch = inject(LaunchService);
  readonly repo = input.required<string>();
  readonly number = input.required<number>();
  /** The PR as last read: approve and merge are bound to its commit. */
  readonly d = input.required<ReviewPrDetail>({ alias: 'detail' });
  /** The person opened it (their own PRs can't be approved). */
  readonly mine = input(false);
  /** Why submitting a review and merging wait (e.g. the diff shown isn't this commit's yet); null when they don't. */
  readonly hold = input<string | null>(null);
  /** Shown in Guided review, where the review panel's drafts from an older commit can be checked against the diff. */
  readonly guided = input(false);
  /** A review was posted: the PR's checks and reviews should be read again. */
  readonly changed = output<void>();
  /** The PR merged. */
  readonly merged$ = output<void>({ alias: 'merged' });

  readonly agentReview = viewChild(AgentReviewComponent);
  private readonly yourReview = viewChild(YourReviewComponent);
  /** Agents installed and signed in; the one picked here, else the one runs start on. */
  readonly agents = computed(() => usableAgents(this.data.agents()));
  readonly agentPick = signal<AgentId | null>(null);
  readonly agent = computed<AgentId>(() => { const p = this.agentPick(); return p && this.agents().some((a) => a.id === p) ? p : this.launch.agent(); });
  readonly agentBusy = computed(() => !!this.agentReview()?.running());
  /** The review showing is the picked agent's: asking again makes a new one. */
  readonly agentDone = computed(() => this.agentReview()?.review()?.agent === this.agent());
  /** The agent findings picked for the review. */
  readonly picks = computed(() => this.agentReview()?.picks() ?? []);
  readonly sending = signal(false);
  readonly mergeErr = signal<string | null>(null);
  readonly merging = signal(false);
  readonly merged = signal(false);
  readonly mergeMethod = signal<MergeMethod>('squash');
  readonly mergeBlock = computed(() => mergeBlock(this.d()));
  readonly mergeNote = computed(() => mergeNote(this.d().mergeState || ''));
  readonly methodLabel = methodLabel;
  /** Bumped per PR, so an answer for the previous one is dropped. */
  private gen = 0;

  constructor() {
    // Another PR or a new commit: start clean, so an open merge can't land on code it wasn't
    // opened for. A re-read of the same commit (checks, reviews) keeps it. A request for the previous
    // one may still be out; its finally won't clear these.
    effect(() => {
      this.repo(); this.number(); this.d().sha;
      untracked(() => {
        this.gen++;
        this.mergeErr.set(null);
        this.merging.set(false);
        this.merged.set(false);
        this.sending.set(false);
      });
    });
    // The server reviews the PR's current head, so an agent review of another commit than the one
    // shown usually means the PR moved since it was read: read it again (once per review), rather
    // than offering the newer review's findings as an older commit's.
    let reread = '';
    effect(() => {
      const r = this.agentReview()?.review();
      const sha = this.d().sha;
      if (r && r.sha !== sha && r.sha !== reread) { reread = r.sha; untracked(() => this.changed.emit()); }
    });
  }

  /** Asks the picked agent for a review: a new one when its review is the one showing, else its saved one if it has one. */
  askAgent(): void {
    const id = this.agent();
    const label = this.agents().find((a) => a.id === id)?.label || id;
    this.agentReview()?.run(id, label, this.agentDone());
  }

  /** The review is on GitHub: its findings are marked posted, and the PR's reviews and threads are read again. */
  reviewed(picks: FindingPick[]): void {
    this.agentReview()?.markPosted(picks);
    this.changed.emit();
  }

  /** Brings the review panel into view (Guided review's "Finish your review"). */
  finishReview(): void { this.yourReview()?.focus(); }

  startMerge(): void {
    this.mergeMethod.set(this.d().mergeMethods[0] || 'squash');
    this.mergeErr.set(null);
    this.merging.set(true);
  }

  async merge(): Promise<void> {
    const gen = this.gen;
    this.sending.set(true);
    this.mergeErr.set(null);
    try {
      await this.api.post('/api/reviews/merge', { repo: this.repo(), number: this.number(), method: this.mergeMethod(), sha: this.d().sha });
      if (gen !== this.gen) return;
      this.merging.set(false);
      this.merged.set(true);
      this.merged$.emit();
    } catch (e) {
      if (gen === this.gen) this.mergeErr.set((e as Error).message);
    } finally {
      if (gen === this.gen) this.sending.set(false);
    }
  }
}
