import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { DiffFile, GuidePoint, ReviewGuide, ReviewPrDetail, SecurityReview } from '../../../../../shared/api';
import { type Chapter, hunkLabel } from './review-guide.util';

/**
 * A PR's guide, in the order to read it: why it exists, the core change, its consequences, the
 * glue, risks, a security review, and what to check. Its links jump to their hunks in the diff;
 * chapters can be ticked off as read.
 */
@Component({
  selector: 'dash-review-chapters',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (guideErr()) {
      <div class="pad"><div class="err-note">{{ guideErr() }}</div><button class="btn sm" type="button" (click)="write.emit(false)">Try again</button></div>
    } @else if (makingGuide()) {
      <div class="pad faint">Reading the pull request and writing the guide… this takes up to a minute.</div>
    } @else if (!guide()) {
      <div class="pad">
        <p>A guide reads the pull request in order: what it's for, the core change, what it affects, the glue, risks and what to check. It's made with Claude (Sonnet) from the PR, its ticket and its diff, and kept for this commit.</p>
        <button class="btn primary sm" type="button" (click)="write.emit(false)" [disabled]="!sha()">Write the guide</button>
      </div>
    } @else {
      @let g = guide()!;
      <section [class.done]="done()['intent']">
        <h3><input type="checkbox" [checked]="done()['intent']" (change)="tick.emit('intent')" aria-label="Mark Intent as read" />1 · Intent</h3>
        @if (g.ticket; as t) { <p class="tkt"><a [href]="t.url" target="_blank" rel="noopener">{{ t.id }}</a> {{ t.title }}</p> }
        <p>{{ g.intent || 'The guide says nothing about intent.' }}</p>
      </section>
      @for (c of pointChapters; track c.id; let i = $index) {
        <section [class.done]="done()[c.id]">
          <h3><input type="checkbox" [checked]="done()[c.id]" (change)="tick.emit(c.id)" [attr.aria-label]="'Mark ' + c.label + ' as read'" />{{ i + 2 }} · {{ c.label }}</h3>
          @let pts = pointsOf(c.id);
          @if (!pts.length) { <p class="faint">{{ c.empty }}</p> }
          @for (p of pts; track $index) {
            <div class="pt">
              <b>{{ p.title }}</b>
              <p>{{ p.text }}</p>
              @if (p.hunks.length && g.sha === sha()) {
                <div class="links">@for (h of p.hunks; track h) { <button class="hl" type="button" (click)="jump.emit(h)">{{ label(h) }}</button> }</div>
              }
            </div>
          }
          @if (c.id === 'risk' && detail(); as d) {
            <p class="checks">Checks: <b [class]="d.checks">{{ d.checks }}</b>@if (d.failingChecks.length) { ({{ d.failingChecks.join(', ') }})}
              · Review: <b>{{ d.decision ? d.decision.replace('_', ' ').toLowerCase() : 'none yet' }}</b></p>
          }
        </section>
      }
      <section [class.done]="done()['security']">
        <h3><input type="checkbox" [checked]="done()['security']" (change)="tick.emit('security')" aria-label="Mark Security as read" />6 · Security</h3>
        @if (secErr()) { <div class="err-note">{{ secErr() }}</div> }
        @if (makingSec()) { <p class="faint">Reviewing the diff for security problems…</p> }
        @else if (security(); as s) {
          <p>{{ s.summary }}</p>
          @for (f of s.findings; track $index) {
            <div class="pt">
              <b><span class="sev" [class]="f.severity">{{ f.severity }}</span> {{ f.title }}</b>
              <p>{{ f.text }}</p>
              @if (f.hunks.length && s.sha === sha()) { <div class="links">@for (h of f.hunks; track h) { <button class="hl" type="button" (click)="jump.emit(h)">{{ label(h) }}</button> }</div> }
            </div>
          }
          <button class="linkish" type="button" (click)="secure.emit(true)">Review again</button>
        } @else {
          <p class="faint">An agent reads the diff for injection, auth mistakes, secrets, unsafe input handling and risky dependency changes.</p>
          <button class="btn sm" type="button" (click)="secure.emit(false)">Run a security review</button>
        }
      </section>
      <section [class.done]="done()['questions']">
        <h3><input type="checkbox" [checked]="done()['questions']" (change)="tick.emit('questions')" aria-label="Mark What to look at as read" />7 · What to look at</h3>
        @if (!g.questions.length) { <p class="faint">No specific questions.</p> }
        <ol>@for (q of g.questions; track $index) { <li>{{ q }}</li> }</ol>
      </section>
      <div class="pad foot"><button class="linkish" type="button" (click)="write.emit(true)">Write the guide again</button></div>
    }
  `,
  styles: [`
    section { padding: 12px 16px; border-top: 1px solid var(--line-soft); }
    section:first-child { border-top: 0; }
    section.done { opacity: .6; }
    h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--ink-faint); font-weight: 600; }
    p { margin: 0 0 6px; font-size: 13px; line-height: 1.5; color: var(--ink); }
    p.faint, .faint { color: var(--ink-faint); }
    .pt { margin: 0 0 10px; }
    .pt b { font-size: 13px; }
    .tkt a { font-family: var(--font-mono); }
    .links { display: flex; flex-wrap: wrap; gap: 6px; }
    .hl { font-family: var(--font-mono); font-size: 11px; padding: 1px 7px; border-radius: 6px; border: 1px solid var(--line); background: #fff; color: var(--brand-700); cursor: pointer; }
    .hl:hover { background: var(--paper-2); }
    .sev { font-family: var(--font-mono); font-size: 10px; text-transform: uppercase; padding: 1px 6px; border-radius: 5px; background: var(--paper-2); }
    .sev.critical, .sev.high { background: var(--red-bg); color: var(--red); }
    .sev.medium { background: var(--yellow-bg); color: var(--yellow); }
    .checks b.failing { color: var(--red); } .checks b.passing { color: var(--green); }
    ol { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.5; }
    .pad { padding: 14px 16px; font-size: 13px; }
    .pad p { margin: 0 0 10px; }
    .foot { border-top: 1px solid var(--line-soft); }
  `],
})
export class ReviewChaptersComponent {
  readonly guide = input<ReviewGuide | null>(null);
  readonly guideErr = input<string | null>(null);
  readonly makingGuide = input(false);
  readonly security = input<SecurityReview | null>(null);
  readonly secErr = input<string | null>(null);
  readonly makingSec = input(false);
  /** The chapters ticked as read. */
  readonly done = input<Record<string, boolean>>({});
  readonly detail = input<ReviewPrDetail | null>(null);
  /** The diff's files, to name the hunks a point is about. */
  readonly files = input<DiffFile[]>([]);
  /** The commit whose diff shows (null: none yet). Hunk ids are per commit, so links only show for a guide of the same one. */
  readonly sha = input<string | null>(null);
  /** Write the guide, or review for security (true: again). */
  readonly write = output<boolean>();
  readonly secure = output<boolean>();
  readonly tick = output<Chapter>();
  /** Show this hunk in the diff. */
  readonly jump = output<string>();

  readonly pointChapters: { id: Chapter & keyof ReviewGuide; label: string; empty: string }[] = [
    { id: 'core', label: 'Core change', empty: 'The guide found no single core change.' },
    { id: 'consequences', label: 'Consequences', empty: 'Nothing beyond the change itself, as far as the diff shows.' },
    { id: 'supporting', label: 'Supporting', empty: 'No glue worth calling out.' },
    { id: 'risk', label: 'Risk & verification', empty: 'No specific risks.' },
  ];

  pointsOf(id: keyof ReviewGuide): GuidePoint[] { return (this.guide()?.[id] as GuidePoint[]) || []; }
  label(id: string): string { return hunkLabel(this.files(), id); }
}
