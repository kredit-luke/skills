import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { DiffFile, DiffHunk, DiffLine, HunkTag, ReviewGuide, ReviewThread, RunMeta } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';
import { ReviewDraftsService } from './review-drafts.service';
import { type DiffRow, splitRows, unifiedRows } from './review-files.util';
import { type DraftComment, noHunkLabel } from './review-guide.util';
import { ReviewThreadComponent } from './review-thread.component';
import { rowKey } from './review-threads.util';

/** A click on a file's name (hunk null) or on one of a hunk's line numbers (hunk.lines[i]). */
export interface OpenInClick { ev: Event; file: DiffFile; hunk: DiffHunk | null; i: number }

/**
 * One file of a PR's diff: a header (its name, tag, counts and the Viewed tick) and, when open,
 * its hunks, unified or side by side. A closed file renders no lines, so a big PR stays quick.
 *
 * GitHub's threads show under their lines. A line of the new side can take a comment: "Add to
 * review" keeps a draft for the Your review panel, "Ask agent to change this" posts it and starts
 * a run that makes the change on the PR's branch. A comment being written survives closing the
 * file and a new commit.
 */
@Component({
  selector: 'dash-review-diff-file',
  imports: [FormsModule, NgTemplateOutlet, ReviewThreadComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let f = file();
    <article class="file" [class.viewed]="viewed()" [attr.aria-label]="f.path">
      <header class="fh">
        <button class="tw" type="button" (click)="toggle.emit()" [attr.aria-expanded]="open()" [attr.aria-label]="(open() ? 'Collapse ' : 'Expand ') + f.path">{{ open() ? '▾' : '▸' }}</button>
        <button class="fn mono oi-trigger" type="button" aria-haspopup="menu" title="Open in Explore, VS Code or on GitHub" (click)="openIn.emit({ ev: $event, file: f, hunk: null, i: -1 })">{{ f.oldPath && f.oldPath !== f.path ? f.oldPath + ' → ' + f.path : f.path }}</button>
        @if (f.status !== 'modified') { <span class="tag">{{ f.status }}</span> }
        @if (tag(); as t) { <span class="tag" [class.review]="t === 'core'">{{ t }}</span> }
        <span class="grow"></span>
        @if (notes()) { <span class="faint cnt">{{ notes() }} {{ notes() === 1 ? 'comment' : 'comments' }}</span> }
        @if (f.additions || f.deletions) { <span class="mono cnt"><span class="add">+{{ f.additions }}</span> <span class="del">−{{ f.deletions }}</span></span> }
        <label class="vw"><input type="checkbox" [checked]="viewed()" (change)="setViewed.emit($any($event.target).checked)" [attr.aria-label]="'Viewed: ' + f.path" /> Viewed</label>
      </header>

      @if (open()) {
        @if (f.binary || !f.hunks.length) { <p class="none faint">{{ noHunkLabel(f) }}</p> }
        @else {
          <div class="body" [style.contain-intrinsic-height]="height()">
            @for (h of hunks(); track h.hunk.id) {
              <div class="hunk" [id]="'hunk-' + h.hunk.id" [class.lit]="lit() === h.hunk.id">
                <div class="hh mono">{{ h.hunk.header }}@if (h.tag) { <span class="tag">{{ h.tag }}</span> }</div>
                <table class="code" [class.split]="split()">
                  @if (split()) { <colgroup><col class="cn" /><col /><col class="cn" /><col /></colgroup> }
                  @else { <colgroup><col class="cn" /><col class="cn" /><col /></colgroup> }
                  <tbody>
                  @for (r of h.rows; track $index) {
                    @let a = r.left == null ? null : h.hunk.lines[r.left];
                    @let b = r.right == null ? null : h.hunk.lines[r.right];
                    @if (split()) {
                      <tr>
                        <td class="n" [class.rm]="a?.t === '-'" [class.nil]="!a">@if (a) { <ng-container *ngTemplateOutlet="oldNo; context: { l: a, i: r.left, h: h.hunk }" /> }</td>
                        <td class="t" [class.rm]="a?.t === '-'" [class.nil]="!a">@if (a) {{{ a.t }}{{ a.text }}}</td>
                        <td class="n" [class.ad]="b?.t === '+'" [class.nil]="!b">@if (b) { <ng-container *ngTemplateOutlet="newNo; context: { l: b, i: r.right, h: h.hunk }" /> }</td>
                        <td class="t" [class.ad]="b?.t === '+'" [class.nil]="!b">@if (b) {{{ b.t }}{{ b.text }}}</td>
                      </tr>
                    } @else {
                      <tr [class.ad]="!a" [class.rm]="!b">
                        <td class="n">@if (a) { <ng-container *ngTemplateOutlet="oldNo; context: { l: a, i: r.left, h: h.hunk }" /> }</td>
                        <td class="n">@if (b) { <ng-container *ngTemplateOutlet="newNo; context: { l: b, i: r.right, h: h.hunk }" /> }</td>
                        <td class="t">{{ (a || b)!.t }}{{ (a || b)!.text }}</td>
                      </tr>
                    }
                    @for (l of linesOf(h.hunk, r); track $index) {
                      @for (t of threadsAt(l); track t.id) {
                        <tr class="note"><td [attr.colspan]="split() ? 4 : 3"><dash-review-thread [thread]="t" [repo]="repo()" [number]="number()" [viewer]="viewer()" (changed)="threadsChanged.emit()" /></td></tr>
                      }
                      @if (l.new != null) {
                        @for (c of draftsAt(l.new); track $index) {
                          <tr class="note"><td [attr.colspan]="split() ? 4 : 3"><div class="draft"><span class="faint">Draft</span> {{ c.body }} <button class="linkish" type="button" (click)="removeDraft(c)">Remove</button></div></td></tr>
                        }
                        @if (composing() === l.new) {
                          <tr class="note"><td [attr.colspan]="split() ? 4 : 3">
                            <div class="composer">
                              <textarea rows="3" [ngModel]="text()" (ngModelChange)="text.set($event)" placeholder="A comment on this line…" aria-label="Comment"></textarea>
                              <div class="btns">
                                <button class="btn sm" type="button" (click)="addDraft(l.new)" [disabled]="!text().trim()">Add to review</button>
                                <button class="btn primary sm" type="button" (click)="askChange(l.new)" [disabled]="!text().trim() || asking()" title="Post this comment and start a run that makes the change on the PR's branch">{{ asking() ? 'Asking…' : 'Ask agent to change this' }}</button>
                                <button class="linkish" type="button" (click)="composing.set(null)">Cancel</button>
                              </div>
                            </div>
                          </td></tr>
                        }
                      }
                    }
                  }
                  </tbody>
                </table>
              </div>
            }
          </div>
        }
      }
    </article>

    <ng-template #oldNo let-l="l" let-i="i" let-h="h"><button class="ln oi-trigger" type="button" aria-haspopup="menu" [attr.aria-label]="'Open ' + file().path + (l.new == null ? ', deleted line ' : ', old line ') + l.old" title="Open in Explore, VS Code or on GitHub" (click)="openIn.emit({ ev: $event, file: file(), hunk: h, i })">{{ l.old }}</button></ng-template>
    <ng-template #newNo let-l="l" let-i="i" let-h="h"><button class="cm" type="button" (click)="compose(l.new)" [attr.aria-label]="'Comment on line ' + l.new" title="Comment on this line">+</button><button class="ln oi-trigger" type="button" aria-haspopup="menu" [attr.aria-label]="'Open ' + file().path + ' at line ' + l.new" title="Open in Explore, VS Code or on GitHub" (click)="openIn.emit({ ev: $event, file: file(), hunk: h, i })">{{ l.new }}</button></ng-template>
  `,
  styles: [`
    :host { display: block; }
    .file { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow-sm); overflow: clip; }
    .fh { position: sticky; top: var(--rv-bar, 0px); z-index: 2; display: flex; align-items: center; gap: 8px; min-height: 36px; box-sizing: border-box; padding: 5px 12px 5px 6px; background: var(--paper-2); font-size: 12px; }
    .viewed .fh { opacity: .75; }
    .tw { all: unset; cursor: pointer; width: 22px; font-size: 16px; line-height: 20px; text-align: center; color: var(--ink-soft); border-radius: 4px; flex: none; }
    .tw:focus-visible, .ln:focus-visible, .fn:focus-visible { outline: 2px solid var(--brand-700); outline-offset: 1px; }
    .grow { flex: 1; }
    .cnt { white-space: nowrap; font-size: 11.5px; }
    .vw { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; cursor: pointer; color: var(--ink-soft); }
    .mono { font-family: var(--font-mono); }
    .add { color: var(--green); } .del { color: var(--red); }
    .faint { color: var(--ink-faint); }
    .none { margin: 0; padding: 10px 14px; font-size: 12.5px; border-top: 1px solid var(--line-soft); }
    .body { content-visibility: auto; }
    .hunk { border-top: 1px solid var(--line-soft); scroll-margin-top: calc(var(--rv-bar, 0px) + 40px); }
    .hunk.lit { box-shadow: inset 3px 0 0 var(--brand-700); }
    .hh { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 24px; box-sizing: border-box; padding: 3px 12px; color: var(--ink-faint); font-size: 11px; overflow-wrap: anywhere; }
    .code { width: 100%; border-collapse: collapse; font-family: var(--font-mono); font-size: 12px; line-height: 18px; table-layout: fixed; }
    .code .cn { width: 44px; }
    .code td { padding: 0 8px; vertical-align: top; }
    .code .n { position: relative; text-align: right; color: var(--ink-faint); user-select: none; }
    .code .t { white-space: pre-wrap; overflow-wrap: anywhere; }
    .code .ad { background: var(--green-bg); }
    .code .rm { background: var(--red-bg); }
    .code .nil { background: var(--paper-2); }
    .split td:nth-child(3) { border-left: 1px solid var(--line-soft); }
    .ln, .fn { all: unset; cursor: pointer; border-radius: 3px; }
    .ln:hover, .fn:hover { color: var(--brand-700); text-decoration: underline; }
    .fn { font-family: var(--font-mono); overflow-wrap: anywhere; min-width: 0; }
    .cm { z-index: 1; position: absolute; left: -2px; top: 0; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 4px; background: var(--accent, #2563eb); color: #fff; font-size: 12px; line-height: 16px; cursor: pointer; opacity: 0; }
    .code tr:hover .cm, .cm:focus-visible { opacity: 1; }
    .code tr.note td { padding: 6px 10px; background: var(--paper-2); white-space: normal; border-left: 0; }
    .composer textarea { width: 100%; box-sizing: border-box; font: inherit; font-size: 12.5px; }
    .composer .btns { display: flex; gap: 8px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
    .draft { font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; }
    @media (max-width: 1000px) { .fh { position: static; flex-wrap: wrap; } }
  `],
})
export class ReviewDiffFileComponent {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly store = inject(ReviewDraftsService);
  readonly repo = input.required<string>();
  readonly number = input.required<number>();
  readonly file = input.required<DiffFile>();
  /** The commit the diff is of: comments are for its lines. */
  readonly sha = input.required<string>();
  readonly tag = input<HunkTag | null>(null);
  /** The guide for this commit, for the hunks whose tag isn't the file's. */
  readonly guide = input<ReviewGuide | null>(null);
  readonly open = input(true);
  readonly viewed = input(false);
  /** Old and new side by side, rather than one column. */
  readonly split = input(false);
  /** The hunk just jumped to. */
  readonly lit = input<string | null>(null);
  /** The PR's threads by diff row (rowKey). */
  readonly threads = input<Map<string, ReviewThread[]>>(new Map());
  /** This file's line comments not posted yet. */
  readonly drafts = input<DraftComment[]>([]);
  /** Open threads and drafts in this file, shown in its header (so a closed file says it has some). */
  readonly notes = input(0);
  readonly viewer = input<string | null>(null);
  readonly toggle = output<void>();
  readonly setViewed = output<boolean>();
  readonly openIn = output<OpenInClick>();
  /** A thread changed or a comment was posted: the PR's threads should be read again. */
  readonly threadsChanged = output<void>();

  /** The new-side line being commented on. */
  readonly composing = signal<number | null>(null);
  readonly text = signal('');
  readonly asking = signal(false);
  /** The commit whose diff the open comment was started on. */
  private composeSha: string | null = null;
  private gone = false;
  noHunkLabel = noHunkLabel;

  /** The hunks as rows (worked out only while the file is open). */
  readonly hunks = computed(() => this.file().hunks.map((hunk) => {
    const own = this.guide() ? this.guide()!.tags[hunk.id] || 'supporting' : null;
    return { hunk, rows: this.split() ? splitRows(hunk.lines) : unifiedRows(hunk.lines), tag: own && own !== this.tag() ? own : null };
  }));
  /** About how tall the lines are, so the page's height is right before they're drawn. */
  readonly height = computed(() => `auto ${this.hunks().reduce((n, h) => n + 25 + h.rows.length * 18, 0)}px`);

  /** A row's lines, once each (an unchanged line is both sides). */
  linesOf(h: DiffHunk, r: DiffRow): DiffLine[] {
    return [...new Set([r.left, r.right])].filter((i): i is number => i != null).map((i) => h.lines[i]);
  }
  threadsAt(l: DiffLine): ReviewThread[] { return this.threads().get(rowKey(this.file().path, l)) || []; }
  draftsAt(line: number): DraftComment[] { return this.drafts().filter((d) => d.line === line); }

  constructor() { inject(DestroyRef).onDestroy(() => { this.gone = true; }); }

  compose(line: number): void {
    if (this.composing() !== line) { this.text.set(''); this.composeSha = this.sha(); }
    this.composing.set(line);
  }

  addDraft(line: number): void {
    const body = this.text().trim();
    if (!body) return;
    // Stamped with the commit it was started on: a refresh while typing makes it a stale draft to check.
    this.store.add(this.repo(), this.number(), { path: this.file().path, line, body, sha: this.composeSha || this.sha() });
    this.text.set('');
    this.composing.set(null);
  }

  removeDraft(c: DraftComment): void { this.store.remove(this.repo(), this.number(), [c]); }

  /** Posts the comment and starts a run that makes the change on the PR's branch. */
  async askChange(line: number): Promise<void> {
    const body = this.text().trim();
    const sha = this.sha();
    if (!body) return;
    if (this.composeSha && this.composeSha !== sha) {
      this.composeSha = sha;
      this.toast.error('The PR got new commits while you were writing: check that line is still the one you mean, then ask again.');
      return;
    }
    this.asking.set(true);
    try {
      const r = await this.api.post<{ run: RunMeta | null; launchError: string | null }>('/api/reviews/ask-change', { repo: this.repo(), number: this.number(), sha, path: this.file().path, line, body });
      this.text.set('');
      this.composing.set(null);
      if (r.run) this.toast.show(`Comment posted; a run is making the change (Activity → ${r.run.label || r.run.id}). This page picks up its push.`);
      else this.toast.error(`Comment posted, but no run started: ${r.launchError}`);
      if (!this.gone) this.threadsChanged.emit(); // not after leaving the PR
    } catch (e) { this.toast.error(`Couldn't ask: ${(e as Error).message}`); }
    finally { this.asking.set(false); }
  }
}
