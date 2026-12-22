import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, linkedSignal, output, signal, untracked, viewChild } from '@angular/core';
import type { DiffFile, HunkTag, ReviewDiff, ReviewGuide, ReviewLocate, ReviewPrDetail, ReviewRelated, ReviewSummary, ReviewThreads, SecurityReview } from '../../../../../shared/api';
import { RouterLink } from '@angular/router';
import { guideLink } from '../factory/factory.util';
import { ApiService } from '../../core/api.service';
import { lsGet, lsSet, relTime } from '../../core/util';
import { OpenInMenuComponent } from './open-in-menu.component';
import { type OpenInTarget, localLine, locateQuery, menuItems, oldSideLine } from './open-in.util';
import { ReviewActionsComponent } from './review-actions.component';
import { ReviewChaptersComponent } from './review-chapters.component';
import { type OpenInClick, ReviewDiffFileComponent } from './review-diff-file.component';
import { ReviewDraftsService } from './review-drafts.service';
import { ReviewFilesComponent } from './review-files.component';
import { type ReviewTab, fileTag, fingerprint, parseViewed, tooMany, treeRows, viewedKey, viewedNow, withViewed } from './review-files.util';
import { CHAPTERS, type DraftComment, progressKey } from './review-guide.util';
import { ReviewRepliesService } from './review-replies.service';
import { ReviewThreadComponent } from './review-thread.component';
import { lineLabel, placeThreads, threadsForDiff, threadsWaiting } from './review-threads.util';
import { shownReviews } from './reviews.util';

/** How often an open PR is checked for new commits. */
const REFRESH_MS = 30_000;
/** How often an open PR's review threads are read again (while the tab is visible). */
const THREADS_MS = 60_000;
/** Side by side needs the room of a wide window. */
const WIDE = '(min-width: 1001px)';
const SPLIT_KEY = 'natterjack.review-diff';
const NO_DRAFTS: DraftComment[] = [];

const CHECKS: Record<string, { label: string; cls: string }> = {
  passing: { label: 'Checks passing', cls: 'good' },
  failing: { label: 'Checks failing', cls: 'bad' },
  pending: { label: 'Checks running', cls: 'amber' },
  none: { label: 'No checks', cls: '' },
};

const DECISIONS: Record<string, { label: string; cls: string }> = {
  APPROVED: { label: 'Approved', cls: 'good' },
  CHANGES_REQUESTED: { label: 'Changes requested', cls: 'bad' },
  REVIEW_REQUIRED: { label: 'Review required', cls: 'amber' },
};

/**
 * One pull request, to review: what it does, and its diff file by file. Beside the diff, three
 * tabs: the file tree with its Viewed ticks, the guide (the order to read the PR in, with links
 * to its hunks), and the reviewer's own review (an agent's findings, the comments and verdict to
 * post, merging). The page makes one of these per PR, so nothing carries over to the next one.
 *
 * Viewed ticks and read chapters are kept in this browser. A tick is for the file's change as it
 * was: a new commit that changes the file un-ticks it. Viewed and generated files start closed, and so
 * do the ones past the first few thousand lines of a big PR.
 *
 * A file's name and a line's numbers open a menu to read that file in Explore, in VS Code or on
 * GitHub at that line; the server picks the local copy (a worktree on the PR's branch, else the
 * main checkout) and the menu says which one opens.
 *
 * The PR's GitHub review threads show under the lines they're on (deleted lines included), with
 * reply and resolve; outdated and file-level ones, and those whose line isn't shown, are listed
 * above the diff. They're read live: on load, on new commits, after the person's own posts, and
 * every minute while the tab is visible. New commits reload the diff in place.
 */
@Component({
  selector: 'dash-review-view',
  imports: [RouterLink, ReviewActionsComponent, ReviewChaptersComponent, ReviewDiffFileComponent, ReviewFilesComponent, OpenInMenuComponent, ReviewThreadComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="head">
      <div class="nav"><ng-content /></div>
      <div class="ttl">
        <h2>{{ detail()?.title || repo() + '#' + number() }}</h2>
        <div class="sub">
          <span class="mono">{{ repo() }}#{{ number() }}</span>
          @if (detail(); as d) {
            · {{ d.author || 'unknown' }} · opened {{ rel(d.createdAt) }} · <span class="mono">{{ d.head }} → {{ d.base }}</span>
            · <span class="add">+{{ d.additions }}</span> <span class="del">−{{ d.deletions }}</span> in {{ d.changedFiles }} {{ d.changedFiles === 1 ? 'file' : 'files' }}
          }
          @if (guide()?.minutes; as m) { · about {{ m }} min to review }
          @if (guide()?.posted; as p) { · <a [href]="p.url" target="_blank" rel="noopener" title="Written by the review-guide skill and posted on the PR">guide posted by {{ p.by }}</a> }
          @if (moved(); as m) { · <span class="moved">updated to {{ m }}</span> }
        </div>
        @if (related(); as r) {
          @if (r.prs.length > 1) {
            <div class="related">Part of {{ r.ticket }}{{ r.title ? ': ' + r.title : '' }}, one change across {{ r.prs.length }} PRs (in the order they were opened):
              @for (p of r.prs; track p.url) {
                @if (p.current) { <b class="mono">{{ p.repo || 'this' }}{{ p.number ? '#' + p.number : '' }}</b> }
                @else if (relLink(p); as q) { <a class="mono" [routerLink]="[]" [queryParams]="q">{{ p.repo || 'PR' }}{{ p.number ? '#' + p.number : '' }}</a> }
                @else { <a class="mono" [href]="p.url" target="_blank" rel="noopener">{{ p.repo || 'PR' }}{{ p.number ? '#' + p.number : '' }}</a> }
                {{ $last ? '' : ' → ' }}
              }
            </div>
          }
        }
        @if (detailErr()) { <div class="err-note">{{ detailErr() }}</div> }
        @if (detail(); as d) {
          <div class="facts">
            @if (d.state === 'MERGED') { <span class="tag good">Merged</span> } @else if (d.state === 'CLOSED') { <span class="tag">Closed</span> }
            @if (d.isDraft) { <span class="tag">Draft</span> }
            <span class="tag" [class]="checks().cls" [title]="d.failingChecks.join(', ')">{{ checks().label }}</span>
            @if (decision(); as dec) { <span class="tag" [class]="dec.cls">{{ dec.label }}</span> }
            @if (d.mergeable === 'CONFLICTING') { <span class="tag bad">Merge conflict</span> }
            @if (d.failingChecks.length) { <span class="failing">Failing: {{ d.failingChecks.join(', ') }}</span> }
          </div>
          <p class="what">
            @if (current(); as s) { {{ s.text }} }
            @else if (sumErr()) { <span class="failing">Couldn't summarize: {{ sumErr() }}</span> }
            @else if (summarizing()) { <span class="faint">Summarizing…</span> }
            @else { <span class="faint">No summary for this commit yet.</span> }
            <button class="linkish" type="button" (click)="summarize(!!current())" [disabled]="summarizing()">{{ current() ? 'Summarize again' : 'Summarize' }}</button>
          </p>
          @if (d.body.trim()) { <details class="more"><summary>Description</summary><pre>{{ d.body }}</pre></details> }
          @if (reviews().length) {
            <details class="more">
              <summary>Reviews ({{ reviews().length }})</summary>
              <ul>
                @for (r of reviews(); track r.author) {
                  <li><b>{{ r.author }}</b> <span class="tag" [class.good]="r.state === 'APPROVED'" [class.bad]="r.state === 'CHANGES_REQUESTED'">{{ stateLabel(r.state) }}</span>
                    @if (r.comments) { <span class="faint">{{ r.comments }} line {{ r.comments === 1 ? 'comment' : 'comments' }}</span> }
                    <span class="faint">{{ rel(r.at) }}</span></li>
                }
              </ul>
            </details>
          }
        }
      </div>
      @if (detail(); as d) { <a class="btn sm" [href]="d.url" target="_blank" rel="noopener">Open on GitHub</a> }
    </div>

    <div class="split">
      <aside class="panel side">
        <div class="tabs" role="tablist" aria-label="Beside the diff">
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'files'" [class.on]="tab() === 'files'" (click)="show('files')">Files @if (files().length) { <span class="n">{{ files().length }}</span> }</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'guide'" [class.on]="tab() === 'guide'" (click)="show('guide')">Guide @if (guide()) { <span class="n" title="Chapters read">{{ doneCount() }}/{{ chapters.length }}</span> }</button>
          <button type="button" role="tab" [attr.aria-selected]="tab() === 'review'" [class.on]="tab() === 'review'" (click)="show('review')">Review @if (waiting(); as n) { <span class="n hot" title="Line comments and findings to post">{{ n }}</span> }</button>
        </div>
        <!-- All three stay: a comment being typed, ticked findings and a running agent review survive switching. -->
        <div role="tabpanel" aria-label="Files" [hidden]="tab() !== 'files'">
          @if (!diff()) {
            @if (diffErr() && detail(); as d) {
              <ul class="plain">@for (f of d.files; track f.path) { <li><span class="mono">{{ f.path }}</span> <span class="add">+{{ f.additions }}</span> <span class="del">−{{ f.deletions }}</span></li> }</ul>
            } @else if (!diffErr()) { <div class="pad faint">Loading…</div> }
          }
          @else { <dash-review-files [rows]="tree()" [tags]="tags()" [notes]="notes()" [viewed]="viewed()" (pick)="showFile($event)" (setViewed)="setViewed($event.path, $event.on)" /> }
        </div>
        <div role="tabpanel" aria-label="Guide" [hidden]="tab() !== 'guide'">
          <dash-review-chapters [guide]="guide()" [guideErr]="guideErr()" [makingGuide]="makingGuide()" [security]="security()" [secErr]="secErr()" [makingSec]="makingSec()" [done]="done()" [detail]="detail()" [files]="files()" [sha]="diff()?.sha ?? null" (write)="makeGuide($event)" (secure)="makeSecurity($event)" (tick)="tick($event)" (jump)="jump($event)" />
        </div>
        <div class="pad" role="tabpanel" aria-label="Review" [hidden]="tab() !== 'review'">
          @if (diffErr() && !diff()) { <div class="warn-note">The diff didn't load here. Try again, or read it on GitHub before you approve or merge.
            @if (detail(); as d) { <label class="read"><input type="checkbox" [checked]="readOnGitHub() === d.sha" (change)="readOnGitHub.set($any($event.target).checked ? d.sha : null)" /> I read this commit's changes on GitHub</label> }</div> }
          @if (detail(); as d) {
            <dash-review-actions [repo]="repo()" [number]="number()" [detail]="d" [mine]="isMine()" [hold]="hold()" (changed)="reviewed()" (merged)="merged.emit()" />
          } @else { <span class="faint">Loading…</span> }
        </div>
      </aside>

      <section class="diff" aria-label="Diff">
        @if (diffErr()) {
          <div class="err-note">Couldn't read the {{ diff() ? "new commit's diff, so this is still the one before it" : 'diff' }}: {{ diffErr() }}
            <button class="linkish" type="button" (click)="retryDiff()">Try again</button></div>
        }
        @if (!diff()) { @if (!diffErr()) { <div class="panel empty">Loading the diff…</div> } }
        @else {
          <div class="bar">
            <span><b>{{ viewed().size }}</b> of {{ files().length }} {{ files().length === 1 ? 'file' : 'files' }} viewed</span>
            @if (drafts().length; as n) {
              <span class="dr"><b>{{ n }}</b> draft {{ n === 1 ? 'comment' : 'comments' }}@if (staleDrafts()) { <span class="tag amber" title="Their lines may have moved: check them in the diff">{{ staleDrafts() }} on an older commit</span> }
                <button class="btn primary sm" type="button" (click)="finishReview()">Finish your review</button>
                <button class="linkish" type="button" (click)="clearDrafts()">Discard</button></span>
            }
            <span class="grow"></span>
            @if (wide()) {
              <div class="seg" role="group" aria-label="How the diff shows">
                <button type="button" [class.on]="!sideBySide()" [attr.aria-pressed]="!sideBySide()" (click)="setSideBySide(false)">Unified</button>
                <button type="button" [class.on]="sideBySide()" [attr.aria-pressed]="sideBySide()" (click)="setSideBySide(true)">Side by side</button>
              </div>
            }
          </div>
          @if (diff()!.truncated) { <div class="warn-note">This diff is too big to show all of it here. Open it on GitHub for the rest.</div> }
          @if (big().size; as n) { <div class="warn-note">This PR is big: {{ n }} {{ n === 1 ? 'file starts' : 'files start' }} closed. Open them here or from the file tree.</div> }
          @if (threadsErr()) { <div class="warn-note">Couldn't read the PR's comment threads: {{ threadsErr() }}</div> }
          @if (threadsWaiting()) { <div class="warn-note">The PR has new commits: its {{ threadsWaiting() }} comment thread(s) show once the new diff loads.</div> }
          @if (placed().elsewhere.length) {
            <details class="grp panel elsewhere">
              <summary><b>Outdated and file comments</b> <span class="faint">({{ placed().elsewhere.length }})</span></summary>
              @for (t of placed().elsewhere; track t.id) {
                <details class="ot">
                  <summary><span class="mono">{{ lineLabel(t) }}</span>
                    @if (t.isOutdated) { <span class="tag amber">outdated</span> } @else if (t.subject === 'FILE') { <span class="tag">file</span> }
                    @if (t.isResolved) { <span class="tag good">resolved</span> }
                    <span class="faint">{{ t.comments.length }} {{ t.comments.length === 1 ? 'comment' : 'comments' }}@if (t.comments[0]; as c) { · {{ c.author }} }</span>
                  </summary>
                  @if (inDiff(t.path)) { <button class="linkish go" type="button" (click)="showFile(t.path)">Show the file</button> }
                  <dash-review-thread [thread]="t" [repo]="repo()" [number]="number()" [viewer]="viewer()" (changed)="refreshThreads()" />
                </details>
              }
            </details>
          }
          @if (!files().length) { <div class="panel empty">This PR changes no files.</div> }
          @for (f of files(); track f.path) {
            <dash-review-diff-file [attr.data-path]="f.path" [repo]="repo()" [number]="number()" [file]="f" [sha]="diff()!.sha" [tag]="tags().get(f.path) ?? null" [guide]="tagGuide()"
              [open]="isOpen(f.path)" [viewed]="viewed().has(f.path)" [split]="wide() && sideBySide()" [lit]="lit()" [threads]="placed().at" [drafts]="draftsOf(f.path)" [notes]="notes().get(f.path) || 0" [viewer]="viewer()"
              (toggle)="toggleFile(f.path)" (setViewed)="setViewed(f.path, $event)" (openIn)="openIn($event)" (threadsChanged)="refreshThreads()" />
          }
        }
      </section>
    </div>
    @if (menu(); as m) {
      <dash-open-in-menu [items]="menuItems()" [title]="m.title" [trigger]="m.trigger" (closed)="menu.set(null)" />
    }
  `,
  styles: [`
    :host { display: block; --rv-bar: 46px; }
    .head { display: flex; align-items: flex-start; gap: 12px; margin-bottom: 14px; }
    .nav { display: flex; gap: 6px; flex: none; }
    .ttl { flex: 1; min-width: 0; }
    h2 { margin: 0; font-size: 17px; line-height: 1.35; overflow-wrap: anywhere; }
    .sub { margin-top: 4px; font-size: 12px; color: var(--ink-faint); overflow-wrap: anywhere; }
    .mono { font-family: var(--font-mono); }
    .add { color: var(--green); } .del { color: var(--red); }
    .faint { color: var(--ink-faint); }
    .moved { color: var(--green); }
    .related { margin-top: 6px; font-size: 12.5px; color: var(--ink-soft); }
    .facts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
    .failing { font-size: 12.5px; color: var(--red); }
    .what { margin: 8px 0 0; max-width: 110ch; font-size: 14px; line-height: 1.5; color: var(--ink); }
    .what .linkish { font-size: 12px; margin-left: 4px; }
    .more { margin-top: 6px; }
    .more summary { cursor: pointer; font-size: 13px; color: var(--ink-soft); }
    .more pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12.5px; background: var(--paper-2); padding: 10px 12px; border-radius: 8px; max-height: 420px; overflow: auto; }
    .more ul { list-style: none; margin: 0; padding: 4px 0; }
    .more li { font-size: 13px; padding: 3px 0; display: flex; align-items: center; gap: 8px; }
    .split { display: grid; grid-template-columns: minmax(280px, 380px) minmax(0, 1fr); gap: 16px; align-items: start; }
    .side { position: sticky; top: 8px; max-height: calc(100vh - 16px); overflow: auto; }
    .tabs { position: sticky; top: 0; z-index: 3; display: flex; background: var(--surface); border-bottom: 1px solid var(--line); }
    .tabs button { flex: 1; border: 0; background: none; padding: 10px 6px 8px; font: inherit; font-size: 13px; font-weight: 550; color: var(--ink-soft); cursor: pointer; border-bottom: 2px solid transparent; }
    .tabs button.on { color: var(--ink); border-bottom-color: var(--brand-700); }
    .tabs button:focus-visible { outline: 2px solid var(--brand-700); outline-offset: -2px; }
    .n { font-family: var(--font-mono); font-size: 11px; color: var(--ink-faint); margin-left: 2px; }
    .n.hot { padding: 0 6px; border-radius: 99px; background: var(--yellow-bg); color: var(--yellow); }
    .pad { padding: 14px 16px; font-size: 13px; }
    [hidden] { display: none; }
    .plain { list-style: none; margin: 0; padding: 10px 14px; font-size: 12px; overflow-wrap: anywhere; }
    .plain li { padding: 2px 0; }
    .read { display: flex; align-items: center; gap: 6px; margin-top: 6px; cursor: pointer; }
    .pad .warn-note { margin-bottom: 12px; }
    .diff { min-width: 0; display: flex; flex-direction: column; gap: 12px; }
    .diff > dash-review-diff-file { scroll-margin-top: var(--rv-bar); }
    .bar { position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 14px; min-height: var(--rv-bar); box-sizing: border-box; padding: 4px 0; font-size: 13px; background: var(--paper); }
    .dr { display: flex; align-items: center; gap: 8px; }
    .grow { flex: 1; }
    .grp > summary { padding: 10px 14px; cursor: pointer; font-size: 13px; }
    .elsewhere > summary .faint { margin-left: 4px; }
    .ot { border-top: 1px solid var(--line-soft); }
    .ot > summary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 14px; cursor: pointer; font-size: 12.5px; }
    .ot > dash-review-thread { display: block; margin: 0 14px 10px; }
    .go { margin: 2px 14px 6px; font-size: 12px; }
    @media (max-width: 1000px) {
      :host { --rv-bar: 0px; }
      .split { grid-template-columns: minmax(0, 1fr); }
      .side { position: static; max-height: 45vh; }
      .bar { position: static; flex-wrap: wrap; }
      .head { flex-wrap: wrap; }
      .ttl { flex-basis: 100%; order: 2; }
    }
  `],
})
export class ReviewViewComponent {
  private readonly api = inject(ApiService);
  private readonly store = inject(ReviewDraftsService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly repo = input.required<string>();
  readonly number = input.required<number>();
  /** The person's login on the code host (their own PRs can't be approved). */
  readonly viewer = input<string | null>(null);
  /** A summary the list already has for it (made on this page). */
  readonly summary = input<ReviewSummary | null>(null);
  /** The tab the page's address asks for. */
  readonly openTab = input<ReviewTab>('files');
  readonly tabChanged = output<ReviewTab>();
  readonly summarized = output<ReviewSummary>();
  /** The PR merged: the list should drop it. */
  readonly merged = output<void>();

  readonly chapters = CHAPTERS;
  readonly tab = linkedSignal(() => this.openTab());
  readonly detail = signal<ReviewPrDetail | null>(null);
  readonly detailErr = signal<string | null>(null);
  readonly summarizing = signal(false);
  readonly sumErr = signal<string | null>(null);
  readonly diff = signal<ReviewDiff | null>(null);
  readonly diffErr = signal<string | null>(null);
  /** The commit the person says they read on GitHub, its diff having failed to load here. */
  readonly readOnGitHub = signal<string | null>(null);
  readonly guide = signal<ReviewGuide | null>(null);
  readonly guideErr = signal<string | null>(null);
  readonly makingGuide = signal(false);
  readonly security = signal<SecurityReview | null>(null);
  readonly secErr = signal<string | null>(null);
  readonly makingSec = signal(false);
  readonly done = signal<Record<string, boolean>>({});
  readonly doneCount = computed(() => CHAPTERS.filter((c) => this.done()[c]).length);
  readonly lit = signal<string | null>(null);
  private readonly actions = viewChild(ReviewActionsComponent);
  /** Line comments not posted yet, kept in this browser per PR. */
  readonly drafts = computed(() => this.store.drafts(this.repo(), this.number())());
  /** Drafts written on another commit than the diff shown: their line numbers may point elsewhere now. */
  readonly staleDrafts = computed(() => { const sha = this.diff()?.sha; return sha ? this.drafts().filter((d) => d.sha !== sha).length : 0; });
  /** What the review would post: drafts and ticked findings. */
  readonly waiting = computed(() => this.drafts().length + (this.actions()?.picks().length || 0));
  /** The short commit the page reloaded to when the PR got new commits, for a moment. */
  readonly moved = signal<string | null>(null);
  /** The factory ticket this PR belongs to and its other PRs, when it's one change across several repos. */
  readonly related = signal<ReviewRelated | null>(null);
  private movedTimer: ReturnType<typeof setTimeout> | null = null;

  /** The summary for the PR's current commit: the detail's own, or one the list made since. */
  readonly current = computed(() => {
    const d = this.detail();
    const s = this.summary();
    if (s && d && s.sha === d.sha) return s;
    return d?.summary || null;
  });
  readonly checks = computed(() => CHECKS[this.detail()?.checks || 'none'] || CHECKS['none']);
  readonly decision = computed(() => DECISIONS[this.detail()?.decision || ''] || null);
  readonly reviews = computed(() => shownReviews(this.detail()?.reviews || []));

  /** The guide, when it's for the commit whose diff shows (its hunk ids mean nothing in another). */
  readonly tagGuide = computed(() => { const g = this.guide(); return g && g.sha === this.diff()?.sha ? g : null; });
  readonly tree = computed(() => treeRows(this.diff()?.files || []));
  /** The files in the tree's order. */
  readonly files = computed<DiffFile[]>(() => this.tree().flatMap((r) => (r.file ? [r.file] : [])));
  readonly tags = computed(() => new Map<string, HunkTag | null>(this.files().map((f) => [f.path, fileTag(f, this.tagGuide())])));
  private readonly prints = computed(() => { const d = this.diff(); return new Map(d ? d.files.map((f) => [f.path, fingerprint(f, d.sha)]) : []); });
  /** The PR's viewed ticks as stored in this browser. */
  private readonly ticks = signal<string | null>(null);
  readonly viewed = computed(() => viewedNow(parseViewed(this.ticks()), this.prints()));
  /** Files that start closed because the PR is too big to draw all of it. */
  readonly big = computed(() => { const t = this.tags(); return tooMany(this.files(), (p) => t.get(p) === 'generated'); });
  /** Files the reviewer opened or closed; the others are open unless viewed, generated or too many. */
  private readonly opened = signal<Map<string, boolean>>(new Map());
  readonly sideBySide = signal(lsGet(SPLIT_KEY) === 'split');
  readonly wide = signal(matchMedia(WIDE).matches);
  private readonly draftsByFile = computed(() => {
    const m = new Map<string, DraftComment[]>();
    for (const d of this.drafts()) { const l = m.get(d.path); if (l) l.push(d); else m.set(d.path, [d]); }
    return m;
  });
  /** Per file: its unresolved threads and its drafts. */
  readonly notes = computed(() => {
    const m = new Map<string, number>();
    const add = (path: string, n: number) => m.set(path, (m.get(path) || 0) + n);
    for (const list of this.placed().at.values()) for (const t of list) if (!t.isResolved) add(t.path, 1);
    for (const [path, list] of this.draftsByFile()) add(path, list.length);
    return m;
  });

  /** The open "open this file" menu: what it's for and the button it came from (id: which opening it is). */
  readonly menu = signal<{ id: number; trigger: HTMLElement; target: Omit<OpenInTarget, 'prUrl'>; title: string } | null>(null);
  private menuSeq = 0;
  /** Where the open menu's file is (GET /api/reviews/locate), asked again each time a menu opens; null while asked. */
  private readonly located = signal<{ id: number; locate: ReviewLocate | null; error: string | null } | null>(null);
  /** What locate needs from the PR's details (its branch, from a fork or not): a new value only when those change. */
  private readonly prRef = computed(() => { const d = this.detail(); return d ? JSON.stringify([d.head, d.cross]) : null; });
  readonly menuItems = computed(() => {
    const m = this.menu();
    if (!m) return [];
    const at = this.located();
    const hit = at && at.id === m.id ? at : null;
    const d = this.detail();
    // The PR's page (for a deleted line on GitHub) arrives with the PR's details.
    const target: OpenInTarget = { ...m.target, prUrl: d?.url || `https://github.com/${m.target.repo}/pull/${this.number()}` };
    return menuItems(hit?.locate ?? null, target, d ? hit?.error ?? null : 'Loading the pull request…');
  });
  /** Bumped per load, and when the PR is left: an answer for an older load is dropped. */
  private gen = 0;
  private gone = false;

  /**
   * Approving or merging binds to the PR's commit: only once the diff on screen is that commit's.
   * When it can't be read at all (too big for GitHub to give, say), they wait for the person to
   * say they read that commit on GitHub.
   */
  readonly hold = computed(() => {
    const d = this.detail(), f = this.diff();
    if (this.diffErr() && f?.sha !== d?.sha) {
      if (f) return "The new commit's diff didn't load: try again above the diff.";
      return d && this.readOnGitHub() === d.sha ? null : "The diff didn't load: try again, or say that you read it on GitHub.";
    }
    return d && f && f.sha === d.sha ? null : "Waiting for this commit's diff to load.";
  });
  readonly isMine = computed(() => { const v = this.viewer(); const d = this.detail(); return !!v && !!d && d.author === v; });
  /** The PR's review threads on GitHub (null until read). */
  readonly threads = signal<ReviewThreads | null>(null);
  readonly threadsErr = signal<string | null>(null);
  /** Each thread on its diff row, or in the list above the diff. */
  readonly placed = computed(() => placeThreads(this.diff()?.files || [], threadsForDiff(this.diff(), this.threads())));
  /** Threads hidden because they're for a newer commit than the diff on screen. */
  readonly threadsWaiting = computed(() => threadsWaiting(this.diff(), this.threads()));
  /** Each thread read gets a number; only the newest one started may show (reads overlap: timer, own writes). */
  private threadsSeq = 0;
  /** Thread reads still running. */
  private threadsReading = 0;
  lineLabel = lineLabel;

  constructor() {
    effect(() => { const repo = this.repo(), n = this.number(); untracked(() => { void this.load(repo, n); }); });
    // An open menu asks where its file is once the PR's details (its branch) are in; every opening asks
    // again (the server keeps git's answers ~10 s), so a worktree made or switched since shows up.
    effect(() => {
      const m = this.menu();
      if (m && this.prRef()) untracked(() => { void this.locate(m); });
    });
    // A new diff (new commits, or another PR) redraws the lines: a menu open on the old one closes.
    effect(() => { this.diff(); untracked(() => this.menu.set(null)); });
    // New commits (a push, or an agent's change): reload the diff, guide and security review for them.
    const timer = setInterval(() => { void this.checkHead(); }, REFRESH_MS);
    // Threads change without commits (a reply, a resolve on GitHub): read them again now and then.
    // A tick while a read is still running (a PR with many threads) is skipped, so reads never pile up.
    const threadsTimer = setInterval(() => { if (!document.hidden && this.diff() && !this.threadsReading) void this.refreshThreads(); }, THREADS_MS);
    // A reply sent from a file closed meanwhile: the threads are read again for it.
    const replies = inject(ReviewRepliesService);
    const seen = replies.settled();
    effect(() => { if (replies.settled() !== seen) untracked(() => { void this.refreshThreads(); }); });
    // Ticks made in another tab show here too.
    const onStorage = (e: StorageEvent) => { if (e.key === viewedKey(this.repo(), this.number())) this.ticks.set(e.newValue); };
    window.addEventListener('storage', onStorage);
    const wide = matchMedia(WIDE);
    const onWide = () => this.wide.set(wide.matches);
    wide.addEventListener('change', onWide);
    inject(DestroyRef).onDestroy(() => { this.gone = true; this.gen++; window.removeEventListener('storage', onStorage); wide.removeEventListener('change', onWide); clearInterval(timer); clearInterval(threadsTimer); if (this.movedTimer) clearTimeout(this.movedTimer); });
  }

  rel(t: string): string { return relTime(t); }
  stateLabel(s: string): string { return s.replace(/_/g, ' ').toLowerCase(); }
  draftsOf(path: string): DraftComment[] { return this.draftsByFile().get(path) || NO_DRAFTS; }
  inDiff(path: string): boolean { return this.prints().has(path); }

  /** Another PR of the ticket, as this page's own query (repo, n). */
  relLink(p: { url: string; state: string | null }) { const q = guideLink({ url: p.url, state: null }); return q && { repo: q.repo, n: q.n }; }

  show(tab: ReviewTab): void { this.tab.set(tab); this.tabChanged.emit(tab); }
  finishReview(): void {
    this.show('review');
    // The tab has to show before the panel can be scrolled to.
    afterNextRender(() => this.actions()?.finishReview(), { injector: this.injector });
  }

  isOpen(path: string): boolean { return this.opened().get(path) ?? !(this.viewed().has(path) || this.tags().get(path) === 'generated' || this.big().has(path)); }
  private setOpen(path: string, open: boolean | null): void {
    this.opened.update((m) => { const n = new Map(m); if (open == null) n.delete(path); else n.set(path, open); return n; });
  }
  toggleFile(path: string): void {
    const open = !this.isOpen(path);
    this.setOpen(path, open);
    if (!open) this.keepInView(path);
  }

  /** Ticking a file closes it, un-ticking opens it (a generated one, or one too many, stays closed). */
  setViewed(path: string, on: boolean): void {
    const key = viewedKey(this.repo(), this.number());
    // From what's stored now: another tab may have ticked other files (or this page's own, when the browser stores nothing).
    const raw = withViewed(lsGet(key) || this.ticks(), path, on ? this.prints().get(path) ?? null : null);
    lsSet(key, raw);
    this.ticks.set(raw);
    this.setOpen(path, null);
    if (on) this.keepInView(path);
  }

  setSideBySide(on: boolean): void { this.sideBySide.set(on); lsSet(SPLIT_KEY, on ? 'split' : 'unified'); }

  private fileEl(path: string): HTMLElement | null {
    return [...this.host.nativeElement.querySelectorAll<HTMLElement>('dash-review-diff-file')].find((e) => e.dataset['path'] === path) || null;
  }
  /**
   * Scrolls to something in the diff once it's drawn. Files off screen only have an estimated
   * height until they come near it, so arriving can move the target (which is also why this
   * isn't a smooth scroll): it's put back in place over the next few frames.
   */
  private scrollTo(target: () => HTMLElement | null): void {
    afterNextRender(() => {
      let left = 5;
      const place = (): void => {
        target()?.scrollIntoView({ block: 'start' });
        if (--left) requestAnimationFrame(place);
      };
      place();
    }, { injector: this.injector });
  }
  /** A long file closed from its middle: its header comes back into view, rather than whatever is that far down. */
  private keepInView(path: string): void {
    const el = this.fileEl(path);
    const at = el?.getBoundingClientRect();
    // Only the file being read: one further up can be ticked in the tree without losing the place.
    if (el && at && at.top < 0 && at.bottom > 0) this.scrollTo(() => el);
  }

  /** Shows a file in the diff, opening it. */
  showFile(path: string): void {
    this.setOpen(path, true);
    this.scrollTo(() => this.fileEl(path));
  }

  /** Shows a hunk in the diff (opening its file) and marks it for a moment. */
  jump(id: string): void {
    const file = this.files().find((f) => f.hunks.some((h) => h.id === id));
    if (!file) return;
    this.setOpen(file.path, true);
    this.lit.set(id);
    this.scrollTo(() => document.getElementById('hunk-' + id));
    setTimeout(() => { if (this.lit() === id) this.lit.set(null); }, 2500);
  }

  /**
   * Opens the menu for a file (its name) or one of a hunk's lines (hunk.lines[i]); a second click on
   * the same button closes it. Both sides' line numbers go along: a copy on the PR's branch opens at
   * the new one (a deleted line: the nearest line of the PR's version), the main checkout's copy at
   * the old one (an added line: the line before it). A deleted line opens the PR's files on GitHub.
   */
  openIn({ ev, file, hunk, i }: OpenInClick): void {
    const trigger = ev.currentTarget as HTMLElement;
    if (this.menu()?.trigger === trigger) { this.menu.set(null); return; }
    const sha = this.diff()?.sha;
    if (!sha) return;
    const l = hunk ? hunk.lines[i] ?? null : null;
    const deleted = l ? l.new == null : file.status === 'deleted';
    const target = {
      hosted: this.api.hosted(), repo: this.repo(), sha, path: file.path, oldPath: file.oldPath, deleted,
      line: hunk ? localLine(hunk.lines, i) : null, oldLine: hunk ? oldSideLine(hunk.lines, i, hunk.oldStart) : null,
    };
    const shown = l ? (l.new ?? l.old) : null;
    this.menu.set({ id: ++this.menuSeq, trigger, target, title: file.path + (shown != null ? ':' + shown : '') });
  }

  /** Asks the server for the open menu's file's local copy; an answer for a menu since closed or moved is dropped. */
  private async locate(m: { id: number; target: { sha: string; path: string; oldPath: string | null } }): Promise<void> {
    const d = this.detail();
    if (!d) return;
    const set = (locate: ReviewLocate | null, error: string | null) => { if (this.menu()?.id === m.id) this.located.set({ id: m.id, locate, error }); };
    set(null, null);
    try {
      const q = locateQuery({ repo: this.repo(), branch: d.head, cross: d.cross, sha: m.target.sha, path: m.target.path, oldPath: m.target.oldPath });
      set(await this.api.get<ReviewLocate>(`/api/reviews/locate?${q}`), null);
    } catch (e) { set(null, (e as Error).message); }
  }
  /** Reads the PR's review threads again (after the person's own post, a thread's change, or on the timer). */
  async refreshThreads(): Promise<void> { await this.loadThreads(this.gen, false); }

  /**
   * Reads the threads for load `gen`. An answer for an older load, or from a read that a newer one
   * started after, is dropped (a slow read mustn't undo a resolve or a reply); a failed read keeps what's shown.
   * Threads read at a newer head than the diff on screen (a push the 30 s head check hasn't seen yet)
   * don't show against the old lines: a read outside load() then reloads for the new commit at once.
   */
  private async loadThreads(gen: number, fromLoad: boolean): Promise<void> {
    const seq = ++this.threadsSeq;
    const current = () => gen === this.gen && seq === this.threadsSeq;
    this.threadsReading++;
    try {
      const t = await this.api.get<ReviewThreads>(`/api/reviews/threads?repo=${encodeURIComponent(this.repo())}&number=${this.number()}`);
      if (!current()) return;
      this.threads.set(t); this.threadsErr.set(null);
      const shown = this.diff()?.sha;
      // Not after a failed diff read: the note says what's going on, and reloading on every read would loop.
      if (!fromLoad && t.head && shown && t.head !== shown && !this.diffErr()) void this.checkHead();
    } catch (e) { if (current()) this.threadsErr.set((e as Error).message); }
    finally { this.threadsReading--; }
  }

  clearDrafts(): void { this.store.clear(this.repo(), this.number()); }

  /** A review was posted from the panel: read the PR's reviews and its threads (the new comments) again. */
  reviewed(): void { void this.refreshDetail(); void this.refreshThreads(); }

  /** Reloads when the PR's head moved since the diff was read (keeping drafts and the scroll). */
  private async checkHead(): Promise<void> {
    // Without a diff (it can't be read), the commit of the details shown.
    const have = this.diff()?.sha ?? (this.diffErr() ? this.detail()?.sha : null);
    if (!have || document.hidden) return;
    const gen = this.gen;
    try {
      const d = await this.api.get<{ sha: string }>(`/api/reviews/head?repo=${encodeURIComponent(this.repo())}&number=${this.number()}`);
      if (gen !== this.gen || !d.sha || d.sha === have) return;
      await this.load(this.repo(), this.number(), true);
      if (this.diff() && this.diff()!.sha !== d.sha) return; // the new diff didn't load: the page says so, and the next check tries again
      this.moved.set(d.sha.slice(0, 7));
      if (this.movedTimer) clearTimeout(this.movedTimer);
      this.movedTimer = setTimeout(() => this.moved.set(null), 15_000);
    } catch {}
  }

  /** Reads the PR's checks and reviews again (after a review was posted from here). */
  async refreshDetail(): Promise<void> {
    const gen = this.gen;
    try {
      const d = await this.api.get<ReviewPrDetail>(`/api/reviews/pr?repo=${encodeURIComponent(this.repo())}&number=${this.number()}`);
      if (gen !== this.gen) return;
      // New commits since the diff was read: reload the diff, guide and checklist with it, not just the header.
      if (d.sha !== this.diff()?.sha) await this.load(this.repo(), this.number(), true);
      else this.detail.set(d);
    } catch { /* keep what's shown */ }
  }

  async summarize(force: boolean): Promise<void> {
    this.summarizing.set(true);
    this.sumErr.set(null);
    try {
      const s = await this.api.post<ReviewSummary>('/api/reviews/summary', { repo: this.repo(), number: this.number(), force });
      if (this.gone) return;
      this.summarized.emit(s);
      // A summary for a newer commit means the PR moved: reload all of it (files, checks, the sha
      // that approve and merge are bound to) rather than pairing new text with the old commit.
      if (s.sha === this.detail()?.sha) this.detail.update((d) => (d ? { ...d, summary: s } : d));
      else void this.refreshDetail();
    } catch (e) { this.sumErr.set((e as Error).message); }
    finally { this.summarizing.set(false); }
  }

  private async load(repo: string, n: number, refresh = false): Promise<void> {
    const gen = ++this.gen;
    // A refresh keeps what's on screen until the new commit's arrives (no flash of "Loading").
    if (!refresh) {
      this.related.set(null);
      this.api.get<ReviewRelated | null>(`/api/reviews/related?repo=${encodeURIComponent(repo)}&number=${n}`).then((r) => { if (gen === this.gen) this.related.set(r); }).catch(() => {});
      for (const s of [this.detail, this.diff, this.guide, this.security, this.threads]) (s as any).set(null);
      this.done.set({});
      this.store.reload(repo, n);
      this.ticks.set(lsGet(viewedKey(repo, n)) || null);
    }
    // A guide or security review being written was for the old load: its result is dropped, so it stops "writing".
    this.makingGuide.set(false); this.makingSec.set(false);
    this.diffErr.set(null); this.guideErr.set(null); this.secErr.set(null); this.threadsErr.set(null);
    const q = `repo=${encodeURIComponent(repo)}&number=${n}`;
    void this.loadThreads(gen, true);
    this.api.get<ReviewPrDetail>(`/api/reviews/pr?${q}`).then((d) => {
      if (gen !== this.gen) return;
      this.detail.set(d); this.detailErr.set(null); this.loadProgress(d.sha);
      if (!refresh && !this.current()) void this.summarize(false);
    }).catch((e) => { if (gen === this.gen && !this.detail()) this.detailErr.set((e as Error).message); });
    // On a refresh, the new commit's (or none yet) replaces the old one when it arrives.
    // A failed read on a refresh clears the old commit's result rather than leaving it against new code.
    this.api.get<ReviewGuide | null>(`/api/reviews/guide?${q}`).then((g) => { if (gen === this.gen && (g || refresh)) this.guide.set(g); })
      .catch(() => { if (gen === this.gen && refresh) this.guide.set(null); });
    this.api.get<SecurityReview | null>(`/api/reviews/security?${q}`).then((s) => { if (gen === this.gen && (s || refresh)) this.security.set(s); })
      .catch(() => { if (gen === this.gen && refresh) this.security.set(null); });
    try {
      const d = await this.api.get<ReviewDiff>(`/api/reviews/diff?${q}`);
      if (gen === this.gen) this.diff.set(d);
    } catch (e) { if (gen === this.gen) this.diffErr.set((e as Error).message); }
  }

  retryDiff(): void { void this.load(this.repo(), this.number(), true); }

  async makeGuide(force: boolean): Promise<void> {
    const gen = this.gen;
    this.makingGuide.set(true);
    this.guideErr.set(null);
    try {
      const g = await this.api.post<ReviewGuide>('/api/reviews/guide', { repo: this.repo(), number: this.number(), force });
      if (gen === this.gen) this.guide.set(g);
    } catch (e) { if (gen === this.gen) this.guideErr.set((e as Error).message); }
    finally { if (gen === this.gen) this.makingGuide.set(false); }
  }

  async makeSecurity(force: boolean): Promise<void> {
    const gen = this.gen;
    this.makingSec.set(true);
    this.secErr.set(null);
    try {
      const s = await this.api.post<SecurityReview>('/api/reviews/security', { repo: this.repo(), number: this.number(), force });
      if (gen === this.gen) this.security.set(s);
    } catch (e) { if (gen === this.gen) this.secErr.set((e as Error).message); }
    finally { if (gen === this.gen) this.makingSec.set(false); }
  }

  tick(c: string): void {
    this.done.update((d) => ({ ...d, [c]: !d[c] }));
    const sha = this.detail()?.sha;
    if (!sha) return;
    try { localStorage.setItem(progressKey(this.repo(), this.number(), sha), JSON.stringify(this.done())); } catch {}
  }

  private loadProgress(sha: string): void {
    try { this.done.set(JSON.parse(localStorage.getItem(progressKey(this.repo(), this.number(), sha)) || '{}') || {}); } catch { this.done.set({}); }
  }
}
