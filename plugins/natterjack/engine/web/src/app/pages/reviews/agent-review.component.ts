import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AgentFinding, AgentId, AgentReview } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { relTime } from '../../core/util';
import { groupFindings, initialPicks, placeOf, postedIn, postedKey, reviewKey } from './agent-review.util';
import type { FindingPick } from './your-review.util';

/**
 * A coding agent's review of a PR on the Reviews page: its findings in four groups (bugs,
 * performance, security, nitpicks), each one pickable and editable. The picked ones go in the
 * Your review panel (picks()), posted with the rest of the review. The "Ask agent for
 * review" button (ReviewActionsComponent) calls run(); a saved review for the PR's current commit shows on its own.
 */
@Component({
  selector: 'dash-agent-review',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (running() || review() || err()) {
      <section class="agent" aria-live="polite">
        <h3>Agent review</h3>
        @if (running()) {
          <p class="faint">{{ runningLabel() }} is reviewing the PR… {{ elapsed() }}s</p>
        } @else if (err()) {
          <p class="err-note">Couldn't review: {{ err() }}</p>
        }
        @if (review(); as r) {
          <p class="by"><b>{{ r.agentLabel }}</b> <span class="faint">· {{ rel(r.at) }}</span> — {{ r.summary || 'No summary.' }}</p>
          @if (!r.findings.length) {
            <p class="faint">No problems found.</p>
          }
          @for (g of groups(); track g.id) {
            <h4>{{ g.label }} <span class="n">{{ g.items.length }}</span></h4>
            <ul class="findings">
              @for (f of g.items; track f.id) {
                <li [class.posted]="posted().has(f.id)">
                  <input type="checkbox" [checked]="picked().has(f.id)" [disabled]="posted().has(f.id)" (change)="toggle(f.id)" [attr.aria-label]="'Include in your review: ' + f.title" />
                  <div class="body">
                    <div class="ttl">
                      @if (f.category !== 'nitpick') { <span class="sev" [class]="f.severity">{{ f.severity }}</span> }
                      <b>{{ f.title }}</b>
                      @if (posted().has(f.id)) { <span class="tag good">Posted</span> }
                    </div>
                    <div class="where">
                      <span class="mono">{{ place(f) || 'The whole PR' }}</span>
                      @if (!f.onDiff) { <span class="faint"> · goes in the review's text, not on a line</span> }
                    </div>
                    @if (editing() === f.id) {
                      <textarea rows="4" [ngModel]="textOf(f)" (ngModelChange)="setText(f.id, $event)" [attr.aria-label]="'Comment for ' + f.title"></textarea>
                      <button class="linkish" type="button" (click)="editing.set(null)">Done</button>
                    } @else {
                      <p>{{ textOf(f) }}</p>
                      @if (!posted().has(f.id)) { <button class="linkish" type="button" (click)="editing.set(f.id)">Edit</button> }
                    }
                  </div>
                </li>
              }
            </ul>
          }
          @if (r.findings.length) {
            <p class="faint note">{{ pickCount() ? pickCount() + ' picked: they go in Your review, posted with it.' : 'Tick the ones to post with Your review.' }}</p>
          }
        }
      </section>
    }
  `,
  styles: [`
    .agent { display: flex; flex-direction: column; gap: 8px; border-top: 1px solid var(--line-soft); padding-top: 12px; }
    h3 { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--ink-faint); font-weight: 600; }
    h4 { margin: 6px 0 0; font-size: 13px; color: var(--ink); }
    h4 .n { font-family: var(--font-mono); font-size: 11px; color: var(--ink-faint); margin-left: 4px; }
    p { margin: 0; font-size: 13px; line-height: 1.5; }
    .by { color: var(--ink-soft); }
    .faint { color: var(--ink-faint); }
    .mono { font-family: var(--font-mono); }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    li { display: flex; gap: 10px; align-items: flex-start; padding: 8px 10px; border: 1px solid var(--line-soft); border-radius: 8px; }
    li.posted { opacity: .7; }
    li > input { margin-top: 3px; }
    .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .ttl { font-size: 13px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; overflow-wrap: anywhere; }
    .where { font-size: 11.5px; color: var(--ink-soft); overflow-wrap: anywhere; }
    .body p { color: var(--ink-soft); white-space: pre-wrap; overflow-wrap: anywhere; }
    textarea { font: inherit; font-size: 13px; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; resize: vertical; width: 100%; box-sizing: border-box; }
    .body .linkish { align-self: flex-start; }
    .sev { font-family: var(--font-mono); font-size: 10px; text-transform: uppercase; padding: 1px 6px; border-radius: 5px; background: var(--paper-2); }
    .sev.high { background: var(--red-bg); color: var(--red); }
    .sev.medium { background: var(--yellow-bg); color: var(--yellow); }
    .note { font-size: 12px; }
  `],
})
export class AgentReviewComponent {
  private readonly api = inject(ApiService);
  readonly repo = input.required<string>();
  readonly number = input.required<number>();
  /** The PR's current commit: a new one reloads (findings are bound to the commit they were made on). */
  readonly sha = input<string | null>(null);

  readonly review = signal<AgentReview | null>(null);
  readonly running = signal(false);
  readonly runningLabel = signal('');
  readonly elapsed = signal(0);
  readonly err = signal<string | null>(null);
  readonly picked = signal<Set<string>>(new Set());
  readonly posted = signal<Set<string>>(new Set());
  readonly edits = signal<Record<string, string>>({});
  readonly editing = signal<string | null>(null);
  private gen = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  readonly groups = computed(() => groupFindings(this.review()?.findings || []));
  /** The picked findings not posted yet, as the Your review panel posts them. */
  readonly picks = computed<FindingPick[]>(() => {
    const r = this.review();
    if (!r) return [];
    return r.findings.filter((f) => this.picked().has(f.id) && !this.posted().has(f.id)).map((f) => ({ finding: f, text: this.textOf(f), agentLabel: r.agentLabel, sha: r.sha, review: reviewKey(r) }));
  });
  readonly pickCount = computed(() => this.picks().length);

  constructor() {
    // Untracked: load() reads the review it replaces, and an effect that depended on it would clear
    // and read again every review that arrives.
    effect(() => { this.sha(); const repo = this.repo(), n = this.number(); untracked(() => { void this.load(repo, n); }); });
    // Another tab posted findings from this review: mark them here too, so they can't go twice.
    const onStorage = (e: StorageEvent) => { if (e.key === postedKey(this.repo(), this.number())) this.syncPosted(e.newValue); };
    try { window.addEventListener('storage', onStorage); } catch { /* no window (tests) */ }
    inject(DestroyRef).onDestroy(() => { this.stopTimer(); try { window.removeEventListener('storage', onStorage); } catch {} });
  }

  rel(t: string): string { return relTime(t); }
  place(f: AgentFinding): string { return placeOf(f); }
  textOf(f: AgentFinding): string { return this.edits()[f.id] ?? f.text; }
  setText(id: string, text: string): void { this.edits.update((m) => ({ ...m, [id]: text })); }
  toggle(id: string): void { this.picked.update((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; }); }
  /** Unticks a pick, when it's from the review showing (not one replaced since). */
  unpick(p: FindingPick): void { if (this.isShown(p)) this.picked.update((s) => { const n = new Set(s); n.delete(p.finding.id); return n; }); }
  /** The review was posted with these picks: the ones from the review showing are marked Posted. */
  markPosted(picks: FindingPick[]): void {
    const ids = picks.filter((p) => this.isShown(p)).map((p) => p.finding.id);
    if (ids.length) this.posted.update((s) => new Set([...s, ...ids]));
  }
  private isShown(p: FindingPick): boolean { return !!this.review()?.findings.includes(p.finding); }

  /** asked: the reviewer just asked the agent for it (not a saved one loading by itself). */
  private show(r: AgentReview | null, asked = false): void {
    this.review.set(r);
    this.picked.set(initialPicks(r?.findings || [], asked));
    // Findings already posted from this review (in an earlier visit too) stay posted: never sent twice.
    let raw: string | null = null;
    try { raw = localStorage.getItem(postedKey(this.repo(), this.number())); } catch {}
    this.syncPosted(raw);
    this.edits.set({});
    this.editing.set(null);
  }

  /** Marks the review's findings posted as the stored value says, and unticks them. */
  private syncPosted(raw: string | null): void {
    const r = this.review();
    const posted = r ? postedIn(raw, reviewKey(r)) : new Set<string>();
    this.posted.set(posted);
    this.picked.update((s) => new Set([...s].filter((id) => !posted.has(id))));
  }

  private async load(repo: string, n: number): Promise<void> {
    const gen = ++this.gen;
    this.stopTimer();
    this.running.set(false);
    this.err.set(null);
    this.show(null);
    try {
      const r = await this.api.get<AgentReview | null>(`/api/reviews/agent?repo=${encodeURIComponent(repo)}&number=${n}`);
      if (gen === this.gen && r) this.show(r);
    } catch { /* no saved review */ }
  }

  /** Asks the agent for a new review (force: even when this agent already reviewed this commit). */
  async run(agent: AgentId, label: string, force: boolean): Promise<void> {
    const gen = this.gen;
    this.running.set(true);
    this.runningLabel.set(label);
    this.err.set(null);
    this.elapsed.set(0);
    this.stopTimer();
    const t0 = Date.now();
    this.timer = setInterval(() => this.elapsed.set(Math.round((Date.now() - t0) / 1000)), 1000);
    try {
      const r = await this.api.post<AgentReview>('/api/reviews/agent', { repo: this.repo(), number: this.number(), agent, force });
      if (gen === this.gen) this.show(r, true);
    } catch (e) {
      if (gen === this.gen) this.err.set((e as Error).message);
    } finally {
      if (gen === this.gen) { this.running.set(false); this.stopTimer(); }
    }
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
