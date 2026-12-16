import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import type { RunMeta, WatchedPr } from '../../../../../shared/api';
import { formatMinutes } from '../../../../../shared/loops';
import { relTime } from '../../core/util';
import { runStatus } from '../../shared/run-status';

/**
 * The run page's Watching tab: what the run's watch follows (its pull requests, a command, or a
 * loop), when it next checks, and Approve / Stop. An ended watch stays listed with why it ended.
 */
@Component({
  selector: 'dash-run-watch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let r = run();
    <div class="rw">
      @if (r.watch; as w) {
        <div class="head" [class.ended]="!!w.endedAt">
          <span class="txt">
            <b>{{ title() }}</b>
            @if (w.endedAt) {
              <span class="sub">Ended {{ rel(w.endedAt) }}@if (w.endReason) {: {{ w.endReason }}}</span>
            } @else {
              <span class="sub">
                @if (w.approval === 'pending') { The dashboard runs this command every {{ w.everyMinutes }} min and resumes this run {{ w.until === 'success' ? 'once it succeeds' : 'when its output changes' }}. Nothing runs until you approve it: check it only reads. }
                @else if (r.status === 'succeeded') {
                  Next {{ w.kind === 'every' ? 'wake-up' : 'check' }} {{ countdown(w.nextCheckAt) }}, every {{ w.everyMinutes }} min;
                  @if (w.kind === 'every') { this run resumes each time. }
                  @else if (w.kind === 'check') { this run resumes {{ w.until === 'success' ? 'once the command succeeds' : 'when its output changes' }}. }
                  @else { this run resumes when something changes, and the watch ends once every PR is merged or closed. }
                }
                @else { Paused while the run is {{ statusLabel() }}; it carries on once the last turn ends fine. }
                Ends {{ rel(w.expiresAt) }}.
              </span>
            }
            @if (w.error) { <span class="err">{{ w.error }}</span> }
          </span>
          @if (!w.endedAt && !r.remote) {
            <span class="acts">
              @if (w.approval === 'pending') { <button class="btn sm primary" (click)="approve.emit()">Approve and start</button> }
              <button class="btn sm" (click)="stop.emit()">{{ w.kind === 'github-pr' ? 'Stop watching' : 'Stop' }}</button>
            </span>
          }
        </div>

        @if (w.prs.length) {
          <ul class="prs">
            @for (p of w.prs; track p.repo + p.number) {
              <li>
                <a class="pr" [href]="prUrl(p)" target="_blank" rel="noopener">{{ p.repo }}#{{ p.number }} ↗</a>
                @if (p.seen; as s) {
                  <span class="chip" [class]="'chip ' + s.state.toLowerCase()">{{ stateLabel(s.state) }}</span>
                  @if (s.state === 'OPEN') {
                    @if (reviewLabel(s.reviewDecision); as rv) { <span class="chip" [class.bad]="s.reviewDecision === 'CHANGES_REQUESTED'" [class.good]="s.reviewDecision === 'APPROVED'">{{ rv }}</span> }
                    @if (s.checks !== 'none') { <span class="chip" [class.bad]="s.checks === 'failing'" [class.good]="s.checks === 'passing'">checks {{ s.checks }}</span> }
                    @if (mergeLabel(s.mergeStateStatus); as m) { <span class="chip bad">{{ m }}</span> }
                  }
                  @if (s.lastReviewBy) { <span class="meta">last review by {{ s.lastReviewBy }}</span> }
                } @else {
                  <span class="meta">not checked yet</span>
                }
              </li>
            }
          </ul>
        }
        @if (w.kind === 'check') {
          <code class="cmd">{{ w.command }}</code>
          @if (w.lastResult; as lr) { <div class="meta">Last check {{ rel(w.lastCheckAt) }}: exit {{ lr.exitCode }}</div> }
        }
        @if (w.kind === 'every' && w.prompt) { <div class="prompt">{{ w.prompt }}</div> }
        <div class="facts">
          @if (w.lastChange) { <span>Last {{ w.kind === 'every' ? 'wake-up' : 'change' }} {{ rel(w.lastChangeAt) }}: {{ w.lastChange }}.</span> }
          @if (w.wakes) { <span>Woken {{ w.wakes }}×.</span> }
          @if (w.quiet) { <span>Nothing to do the last {{ w.quiet }} {{ w.quiet === 1 ? 'time' : 'times' }}.</span> }
        </div>
      } @else {
        <div class="empty-tab">
          <b>Nothing is being watched</b>
          <p>When Claude opens pull requests, or waits on a deploy or a job, it can end its turn with a watch.
            The dashboard then checks every few minutes and resumes this run when something changes: a review or comment,
            failing checks, a merge, or the command's output. The pull requests it watches are listed here, with links.</p>
          <p>To start one, reply with something like "watch the PRs and fix review feedback".</p>
        </div>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .rw { padding: 1rem 1.1rem; display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
    .head { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; background: var(--blue-bg); border: 1px solid #D6DBF2; border-radius: 8px; padding: 10px 12px; }
    .head.ended { background: var(--surface); border-color: var(--line); }
    .txt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .sub, .meta, .facts { color: var(--ink-soft); font-size: 12.5px; }
    .err { color: var(--red); }
    .acts { display: inline-flex; gap: 6px; flex: none; }
    .prs { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: 8px; background: #fff; }
    .prs li { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 12px; }
    .prs li + li { border-top: 1px solid var(--line); }
    .pr { font-family: var(--mono); font-size: 12.5px; color: var(--brand-700); text-decoration: none; margin-right: 4px; }
    .pr:hover { text-decoration: underline; }
    .chip { font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--line); color: var(--ink-soft); background: var(--surface); white-space: nowrap; }
    .chip.merged { color: #6E40C9; border-color: #D8C8F5; background: #F5F0FF; }
    .chip.closed, .chip.bad { color: var(--red); border-color: #F2C9C4; background: #FFF4F2; }
    .chip.good, .chip.open { color: var(--brand-800); border-color: #CDE3D3; background: #F1F8F3; }
    .cmd { display: block; white-space: pre-wrap; word-break: break-all; font-family: var(--mono); font-size: 12px; background: #fff; border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; }
    .prompt { white-space: pre-wrap; font-style: italic; color: var(--ink-soft); }
    .facts { display: flex; gap: 8px; flex-wrap: wrap; }
    .facts:empty { display: none; }
    @media (max-width: 640px) { .head { flex-direction: column; } }
  `],
})
export class RunWatchComponent {
  readonly run = input.required<RunMeta>();
  /** Date.now(), ticking: the next check's countdown. */
  readonly now = input(Date.now());
  readonly approve = output<void>();
  readonly stop = output<void>();

  readonly statusLabel = computed(() => runStatus(this.run()).label.toLowerCase());
  readonly title = computed(() => {
    const w = this.run().watch;
    if (!w) return '';
    if (w.kind === 'every') return `Looping every ${formatMinutes(w.everyMinutes)}`;
    if (w.kind === 'check') return w.approval === 'pending' ? 'Claude wants to watch a command' : `Watching a command ${w.until === 'success' ? 'until it succeeds' : 'for changes'}`;
    const n = w.prs.length;
    return `${w.endedAt ? 'Watched' : 'Watching'} ${n} pull request${n === 1 ? '' : 's'}`;
  });

  rel(t: string | null | undefined): string { return relTime(t); }
  /** "in 4:32" until the watch's next check, then "now" while the server runs it. */
  countdown(t: string): string {
    const left = Math.ceil((Date.parse(t) - this.now()) / 1000);
    if (!(left > 0)) return 'now';
    const m = Math.floor(left / 60), s = left % 60;
    return 'in ' + m + ':' + String(s).padStart(2, '0');
  }
  prUrl(p: WatchedPr): string { return `https://github.com/${p.repo}/pull/${p.number}`; }
  stateLabel(s: string): string { return s === 'MERGED' ? 'merged' : s === 'CLOSED' ? 'closed' : 'open'; }
  reviewLabel(d: string): string {
    return d === 'APPROVED' ? 'approved' : d === 'CHANGES_REQUESTED' ? 'changes requested' : d === 'REVIEW_REQUIRED' ? 'review required' : '';
  }
  mergeLabel(m: string): string { return m === 'BEHIND' ? 'behind its base' : m === 'DIRTY' ? 'conflicts' : ''; }
}
