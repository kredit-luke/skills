import { ChangeDetectionStrategy, Component, computed, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { BotView, RunMeta } from '../../../../../shared/api';
import { agentLabel } from '../../core/agents';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { botReadOnly, llmSummary } from '../bots/bots.util';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { ToastService } from '../../core/toast.service';
import { LaunchService } from '../../core/launch.service';
import { SmallScreenService } from '../../core/small-screen';
import { lsGet, lsSet } from '../../core/util';
import { RunRowComponent } from '../../shared/run-row.component';
import { filterRuns, MANUAL_RUNS, NO_BOT, routineOf, toReview, unrated, watching } from '../../shared/run-status';
import { QuestionDock } from './question-dock';
import { RunDetailComponent } from './run-detail.component';
import { RunQuestionsComponent } from './run-questions.component';
import { TerminalSessionsComponent } from './terminal-sessions.component';

/**
 * Status chips. Selecting several shows runs matching any of them; none selected = all. `data`
 * gives "Needs answer" (and so Focus) the same rule as the Activity waiting pill.
 */
const CHIPS: { key: string; label: string; test: (r: RunMeta, data: DataService) => boolean }[] = [
  { key: 'flagged', label: 'Flagged', test: (r) => !!r.flagged },
  { key: 'running', label: 'Running', test: (r) => r.status === 'running' },
  { key: 'waiting', label: 'Needs answer', test: (r, data) => data.needsAnswer(r) },
  { key: 'watching', label: 'Watching', test: (r) => r.status !== 'running' && r.status !== 'waiting' && watching(r) },
  { key: 'review', label: 'To review', test: (r) => toReview(r) },
  { key: 'succeeded', label: 'Done', test: (r) => r.status === 'succeeded' },
  { key: 'failed', label: 'Failed', test: (r) => r.status === 'failed' || r.status === 'interrupted' },
  { key: 'cancelled', label: 'Cancelled', test: (r) => r.status === 'cancelled' },
  { key: 'handedOff', label: 'In terminal', test: (r) => r.status === 'handedOff' },
  { key: 'unrated', label: 'Unrated', test: (r) => unrated(r) },
];
/** What's being worked on now: flagged, running, waiting for an answer, or watching something (a PR, CI). Finished runs aren't in it, rated or not. */
const FOCUS = ['flagged', 'running', 'waiting', 'watching'];
/** Focus before it dropped "To review": a saved or bookmarked old Focus opens as today's. */
const OLD_FOCUS = ['flagged', 'running', 'waiting', 'review'];
const KEYS = new Set(CHIPS.map((c) => c.key));
/** The statuses in History's chip row; the others are under Filters (the row was four lines of chips). */
const MAIN_CHIPS = new Set(['waiting', 'running']);
/** The last "Autonomous only" choice, used when the URL has no ?autonomous=. */
const AUTONOMOUS_KEY = 'dash.runs.autonomous';
/** The left column's widths (localStorage) and limits; SPLIT_PX is .split's width in runs.component.scss. */
const HISTORY_W_KEY = 'dash.runs.historyWidth';
const ASKING_W_KEY = 'dash.runs.questionsShare';
const HISTORY_W_DEFAULT = 400;
const HISTORY_OPEN_KEY = 'dash.runs.historyOpenWhileAsking';
/** The last "Started by" choice, used when the URL has no ?routine=. */
const ROUTINE_KEY = 'dash.runs.routine';
const ASKING_W_DEFAULT = 0.5;
const LEFT_MIN_PX = 280;
const RUN_MIN_PX = 420;
const SPLIT_PX = 16;
const parse = (s: string | null | undefined) => {
  const keys = String(s || '').split(',').map((x) => x.trim());
  if (keys.length === OLD_FOCUS.length && OLD_FOCUS.every((k) => keys.includes(k))) return new Set(FOCUS);
  return new Set(keys.filter((x) => KEYS.has(x)));
};

@Component({
  selector: 'dash-runs',
  imports: [RouterLink, BotAvatarComponent, RunRowComponent, RunDetailComponent, RunQuestionsComponent, TerminalSessionsComponent],
  providers: [QuestionDock],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './runs.component.scss',
  template: `
    @if (filterBot(); as b) {
      <!-- Filtered to one bot (its page's Recent, or "See all runs"): its heading, not Activity's, so the filter is plain. -->
      <div class="bot-head" [style.--bot]="b.color">
        <dash-bot-avatar [bot]="b" [size]="44" />
        <div class="bh-main">
          <div class="bh-eyebrow">Activity · filtered to one bot</div>
          <h1>{{ b.name }}</h1>
          <div class="bh-meta">@if (b.description) { <span>{{ b.description }}</span><span class="sep">·</span> }<span>{{ botLlm(b) }}</span></div>
        </div>
        <span class="grow"></span>
        <a class="btn sm primary" [routerLink]="['/bots', b.id]" title="Back to its page, to message it">Message</a>
        <button class="btn sm" type="button" (click)="setBot('')" title="Show every run, not just this bot's">Show all runs ×</button>
      </div>
    } @else {
    <!-- One line: the title and New session (From terminal is under History's Filters). -->
    <div class="act-head"><h1>Activity</h1><span class="grow"></span>
      <button class="btn primary sm" type="button" (click)="newSession()" title="Start a new run in its own session">New session</button>
    </div>
    }
    <!-- Small screens show one thing at a time: the list, or the open run with "All runs" back to the list. -->
    <div class="runs-layout" #layout [class.has-run]="!!selectedId()" [class.asking]="!!dock.host()" [style.--left-w]="leftWidth()">
      <div class="col">
        @if (dock.host(); as h) {
          <div class="panel q-panel">
            <div class="panel-h"><h2>Needs your answer</h2><span class="shown" [title]="h.run().label || ''">{{ h.run().label }}</span></div>
            <dash-run-questions [host]="h" [docked]="true" />
          </div>
        }
        @if (fromTerminal()) { <dash-terminal-sessions (closed)="fromTerminal.set(false)" /> }
        @let folded = !!dock.host() && !historyOpen();
        <div class="panel history" [class.folded]="folded">
          @if (dock.host()) {
            <button type="button" class="panel-h fold" [attr.aria-expanded]="!folded" (click)="toggleHistory()"
              [title]="folded ? 'Show the runs, to open another one' : 'Hide the runs, to give the questions the room'">
              <h2>History</h2>
              @if (waitingOthers(); as n) { <span class="n-hot" title="Other runs waiting for your answer">{{ n }} waiting</span> }
              <span class="shown">{{ list().length }} of {{ data.activityRuns().length }}</span>
              <span class="caret">{{ folded ? '▸' : '▾' }}</span>
            </button>
          } @else {
            <div class="panel-h"><h2>History</h2><span class="shown">{{ list().length }} of {{ data.activityRuns().length }}</span>
              <button type="button" class="btn sm ghost sel-toggle" [class.on]="picking()" (click)="togglePicking()" [title]="picking() ? 'Stop selecting' : 'Select runs to delete'">{{ picking() ? 'Done' : 'Select' }}</button></div>
          }
          @if (!folded) {
          <div class="hist-filters">
            <div class="hf-row">
              <input type="search" class="run-search" placeholder="Search titles…" aria-label="Search runs by title or ticket"
                [value]="q()" (input)="setQuery($any($event.target).value)" (keydown.escape)="setQuery('')" />
              <button type="button" class="chip" [class.on]="moreOpen()" [attr.aria-expanded]="moreOpen()" (click)="moreOpen.set(!moreOpen())"
                title="Status, who started it, which bot, autonomous only">Filters @if (filterCount()) { <span class="n hot">{{ filterCount() }}</span> }</button>
            </div>
            @if (moreOpen()) {
              <div class="hf-more">
                @if (!api.hosted()) {
                  <button type="button" class="btn sm hf-term" [class.on]="fromTerminal()" (click)="fromTerminal.set(!fromTerminal())" title="Open a Claude Code session you started in a terminal here">Open a terminal session…</button>
                }
                <div class="hf-status" role="group" aria-label="More statuses">
                  <span class="hf-l">Status</span>
                  @for (c of chips(); track c.key) {
                    @if (!c.main && (c.count || selected().has(c.key))) {
                      <button type="button" class="chip" [class.on]="selected().has(c.key)" [attr.aria-pressed]="selected().has(c.key)" (click)="toggle(c.key)">
                        {{ c.label }} <span class="n" [class.hot]="c.hot">{{ c.count }}</span>
                      </button>
                    }
                  }
                </div>
                <label>Started by
                  <select id="routine-filter" [value]="routine()" (change)="setRoutine($any($event.target).value)">
                    <option value="" [selected]="!routine()">Anyone</option>
                    <option [value]="manual" [selected]="routine() === manual">You (not a routine)</option>
                    @if (routineOptions().length) {
                      <optgroup label="Routines">
                        @for (o of routineOptions(); track o.id) { <option [value]="o.id" [selected]="o.id === routine()">{{ o.label }}</option> }
                      </optgroup>
                    }
                  </select>
                </label>
                @if (botOptions().length) {
                  <label>Bot
                    <select (change)="setBot($any($event.target).value)">
                      <option value="" [selected]="!bot()">Any</option>
                      @for (b of botOptions(); track b.id) { <option [value]="b.id" [selected]="b.id === bot()">{{ b.name }}</option> }
                    </select>
                  </label>
                }
                <label class="chk" title="Only runs that decide on their own, without asking (implement --auto, the Factory in autonomous mode)">
                  <input type="checkbox" [checked]="autonomous()" (change)="setAutonomous($any($event.target).checked)"> Autonomous only
                </label>
              </div>
            }
            @if (activeFilters().length) {
              <div class="hf-active">
                @for (f of activeFilters(); track f.key) {
                  <button type="button" class="chip on" (click)="clearFilter(f.key)" [title]="'Remove this filter'">
                    @if (f.color) { <span class="dot" [style.background]="f.color"></span> }{{ f.label }} ×
                  </button>
                }
              </div>
            }
            <div class="chips" role="group" aria-label="Filter runs by status">
              <button type="button" class="chip preset" [class.on]="isFocus()" (click)="setFilter(isFocus() ? [] : focus)" title="Only what's being worked on now: flagged, running, waiting for an answer, or watching a PR or a check">Focus</button>
              <button type="button" class="chip" [class.on]="!selected().size" (click)="setFilter([])">All</button>
              <span class="sep"></span>
              <!-- Needs answer and Running, plus any other status picked in Filters (not Focus's own): the rest live in Filters. -->
              @for (c of chips(); track c.key) {
                @if (c.main ? c.count || selected().has(c.key) : selected().has(c.key) && !isFocus()) {
                  <button type="button" class="chip" [class.on]="selected().has(c.key)" [attr.aria-pressed]="selected().has(c.key)" (click)="toggle(c.key)">
                    {{ c.label }} <span class="n" [class.hot]="c.hot">{{ c.count }}</span>
                  </button>
                }
              }
            </div>
          </div>
          @if (picking()) {
            <!-- Bulk delete: tick runs (a row click ticks it instead of opening it), then Delete. -->
            <div class="pick-bar">
              <label class="chk"><input type="checkbox" [checked]="allPicked()" [indeterminate]="picked().size > 0 && !allPicked()" (change)="pickAll($any($event.target).checked)"> {{ picked().size ? picked().size + ' selected' : 'Select all shown' }}</label>
              <span class="grow"></span>
              <button type="button" class="btn sm danger" [disabled]="!picked().size || deleting()" (click)="deletePicked()">{{ deleting() ? 'Deleting…' : 'Delete' }}</button>
            </div>
          }
          <div class="panel-b runs-list" [class.picking]="picking()">
            @for (r of list(); track r.id) {
              @if (picking()) {
                <div class="pick-row" [class.on]="picked().has(r.id)" [class.off]="!pickable(r)" (click)="pickable(r) && togglePick(r.id)" [title]="pickable(r) ? '' : unpickableWhy(r)">
                  <input type="checkbox" [checked]="picked().has(r.id)" [disabled]="!pickable(r)" (click)="$event.stopPropagation()" (change)="togglePick(r.id)" [attr.aria-label]="'Select ' + (r.label || r.id)" />
                  <dash-run-row [run]="r" [selected]="false" [keepQuery]="true" />
                </div>
              } @else {
                <dash-run-row [run]="r" [selected]="r.id === selectedId()" [keepQuery]="true" />
              }
            }
            @empty { <div class="empty">{{ q() || routine() || bot() || autonomous() ? 'No runs match.' : selected().size ? 'Nothing here right now.' : 'No runs yet.' }}</div> }
          </div>
          }
        </div>
      </div>
      <div class="split" role="separator" aria-orientation="vertical" aria-label="Resize the left column" tabindex="0"
        [attr.aria-valuenow]="split().now" [attr.aria-valuemin]="split().min" [attr.aria-valuemax]="split().max" [attr.aria-valuetext]="split().now + '% of the page'"
        title="Drag to resize · double-click to reset" (pointerdown)="dragStart($event)" (dblclick)="resetWidth()" (keydown)="onSplitKey($event)"></div>
      <div class="detail-col">
        @if (selectedId(); as id) {
          <a class="back" routerLink="/runs" queryParamsHandling="preserve">← All runs</a>
          <dash-run-detail [runId]="id" />
        } @else {
          <div class="panel"><div class="empty" style="padding:3rem">Select a run.</div></div>
        }
      </div>
    </div>
  `,
})
export class RunsComponent {
  readonly data = inject(DataService);
  /** The open run's questions, when they're docked in the left column (question-dock.ts). */
  readonly dock = inject(QuestionDock);
  private readonly layout = viewChild<ElementRef<HTMLElement>>('layout');
  /**
   * The left column's width, dragged with the handle beside it. Kept per mode: History in px
   * (default 400), the questions as a share of the page (default half), so each opens as you left it.
   */
  readonly historyPx = signal(Number(lsGet(HISTORY_W_KEY, '')) || HISTORY_W_DEFAULT);
  readonly askingShare = signal(Number(lsGet(ASKING_W_KEY, '')) || ASKING_W_DEFAULT);
  /**
   * While questions are docked, History sits folded under them (one click to open, so another run
   * is always reachable). Your last choice is kept.
   */
  readonly historyOpen = signal(lsGet(HISTORY_OPEN_KEY, '') === '1');
  /** Runs other than the open one waiting for your answer: shown on the folded History bar. */
  readonly waitingOthers = computed(() =>
    this.data.activityRuns().filter((r) => r.id !== this.selectedId() && this.data.needsAnswer(r)).length);
  /** The page's width, for the separator's value (a ResizeObserver in the constructor). */
  private readonly layoutW = signal(0);
  /**
   * The separator's value for assistive tech: the left column's rendered share of the page, in %,
   * clamped the way the CSS track is (LEFT_MIN_PX to the width less the run's minimum).
   */
  readonly split = computed(() => {
    const w = this.layoutW();
    if (!w) return { now: 0, min: 0, max: 100 };
    const hi = Math.max(LEFT_MIN_PX, w - SPLIT_PX - RUN_MIN_PX);
    const want = this.dock.host() ? this.askingShare() * w : this.historyPx();
    const pctOf = (px: number) => Math.round((px / w) * 100);
    return { now: pctOf(Math.max(LEFT_MIN_PX, Math.min(want, hi))), min: pctOf(LEFT_MIN_PX), max: pctOf(hi) };
  });
  toggleHistory(): void {
    this.historyOpen.set(!this.historyOpen());
    lsSet(HISTORY_OPEN_KEY, this.historyOpen() ? '1' : '0');
  }
  readonly leftWidth = computed(() => this.dock.host() ? (this.askingShare() * 100).toFixed(2) + '%' : this.historyPx() + 'px');
  readonly api = inject(ApiService);
  /** The "From terminal" list is open. */
  readonly fromTerminal = signal(false);
  private readonly launch = inject(LaunchService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  /** Phone-sized: the list and the open run take turns (runs.component.scss). */
  private readonly small = inject(SmallScreenService).matches;
  /** Route param (/runs/:id), bound via withComponentInputBinding. */
  readonly id = input<string | undefined>(undefined);
  readonly focus = FOCUS;
  /** Selected status chips: from the URL (?status=running,waiting) if present, else the last choice. */
  readonly selected = signal<Set<string>>(parse(this.route.snapshot.queryParamMap.get('status') ?? lsGet('dash.runs.status', '')));
  readonly isFocus = computed(() => this.selected().size === FOCUS.length && FOCUS.every((k) => this.selected().has(k)));
  readonly chips = computed(() => CHIPS.map((c) => {
    const count = this.scoped().filter((r) => c.test(r, this.data)).length;
    return { key: c.key, label: c.label, count, main: MAIN_CHIPS.has(c.key), hot: (c.key === 'waiting' || c.key === 'running' || c.key === 'flagged') && count > 0 };
  }));

  /**
   * "Started by": one routine's runs (?routine=<id>, also set by a routine's History link on Loops),
   * MANUAL_RUNS for the runs no routine started, or empty for all. Without ?routine= in the URL, the last choice.
   */
  private readonly query = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly manual = MANUAL_RUNS;
  readonly routine = computed(() => this.query().get('routine') ?? lsGet(ROUTINE_KEY, ''));
  /** ?bot=<id> (a bot card's History): only that bot's runs, its messages and its schedules. */
  readonly bot = computed(() => this.query().get('bot') || '');
  readonly botOptions = computed(() => {
    const list = (this.data.bots() || []).map((b) => ({ id: b.id, name: b.name, color: b.color }));
    // The filter in the URL always has an option, even for a deleted bot.
    const id = this.bot();
    if (id && !list.some((b) => b.id === id)) list.push({ id, name: id === NO_BOT ? 'Not a bot' : id, color: '' });
    return list;
  });
  /** The Filters panel (Started by, Bot, Autonomous) is open. */
  readonly moreOpen = signal(false);
  /** What Filters narrows to now, each a removable chip under the search. */
  /** Filters' badge: its own filters, plus the statuses picked inside it (Focus's own don't count: Focus says so). */
  readonly filterCount = computed(() => this.activeFilters().length + (this.isFocus() ? 0 : this.chips().filter((c) => !c.main && this.selected().has(c.key)).length));
  /** The bot ?bot= filters to, when it is one of the bots here: the page heading becomes its. */
  readonly filterBot = computed(() => (this.data.bots() || []).find((b) => b.id === this.bot()) || null);
  botLlm(b: BotView): string { return llmSummary(b, agentLabel) + (botReadOnly(b) ? ' · read-only' : ''); }
  readonly activeFilters = computed(() => {
    const out: { key: 'routine' | 'bot' | 'autonomous'; label: string; color?: string }[] = [];
    const r = this.routine();
    if (r) out.push({ key: 'routine', label: r === MANUAL_RUNS ? 'Started by you' : 'Routine: ' + (this.routineOptions().find((o) => o.id === r)?.label || r) });
    const b = this.botOptions().find((o) => o.id === this.bot());
    // A bot with a heading of its own (filterBot) needs no chip; a deleted one (just an id) still gets one.
    if (b && !this.filterBot()) out.push({ key: 'bot', label: b.name, color: b.color });
    if (this.autonomous()) out.push({ key: 'autonomous', label: 'Autonomous' });
    return out;
  });
  /** The title search (?q=). Set straight away on typing; the URL follows. */
  readonly q = signal(this.route.snapshot.queryParamMap.get('q') || '');
  /** The routines to pick from: every one defined, plus any that only exist in the history. */
  readonly routineOptions = computed(() => {
    const byId = new Map<string, string>();
    for (const r of this.data.routines() || []) byId.set(r.id, r.label || r.id);
    for (const r of this.data.activityRuns()) { const id = routineOf(r); if (id && !byId.has(id)) byId.set(id, id); }
    // The filter in the URL always has an option, even for a deleted routine with no runs left in the feed.
    const active = this.routine();
    if (active && active !== MANUAL_RUNS && !byId.has(active)) byId.set(active, active);
    return [...byId].map(([id, label]) => ({ id, label }));
  });
  /** The runs the status chips count and filter: narrowed by "Started by" and the search. */
  /** "Autonomous only" (?autonomous=1); without it in the URL, the last choice. */
  readonly autonomous = computed(() => (this.query().get('autonomous') ?? lsGet(AUTONOMOUS_KEY, '')) === '1');
  private readonly scoped = computed(() => filterRuns(this.data.activityRuns(), { routine: this.routine(), bot: this.bot(), q: this.q(), autonomous: this.autonomous() }));

  readonly selectedId = computed(() => this.id() || null);

  // ------------------------------------------------------------ bulk delete (History's Select)

  private readonly toast = inject(ToastService);
  readonly picking = signal(false);
  readonly picked = signal<ReadonlySet<string>>(new Set());
  readonly deleting = signal(false);
  /** Not one mid-turn or on its way to hosted (the server refuses those), nor one mirrored from your computer. */
  pickable(r: RunMeta): boolean { return !r.remote && r.status !== 'running' && !r.handoffPendingAt; }
  unpickableWhy(r: RunMeta): string {
    return r.remote ? 'Mirrored from your computer: delete it there.' : r.status === 'running' ? 'Running: stop it first.' : 'Being sent to the hosted dashboard.';
  }
  /** Every run shown that can be deleted is ticked. */
  readonly allPicked = computed(() => { const can = this.list().filter((r) => this.pickable(r)); return !!can.length && can.every((r) => this.picked().has(r.id)); });
  togglePicking(): void { this.picking.update((on) => !on); this.picked.set(new Set()); }
  togglePick(id: string): void { this.picked.update((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; }); }
  pickAll(on: boolean): void { this.picked.set(on ? new Set(this.list().filter((r) => this.pickable(r)).map((r) => r.id)) : new Set()); }
  async deletePicked(): Promise<void> {
    // Only what's still shown and deletable: a filter or a run starting since it was ticked can change that.
    const ids = this.list().filter((r) => this.picked().has(r.id) && this.pickable(r)).map((r) => r.id);
    if (!ids.length || this.deleting()) return;
    if (!confirm(`Delete ${ids.length} run${ids.length === 1 ? '' : 's'} for good? Their transcripts, changes and files go too. This can't be undone.`)) return;
    this.deleting.set(true);
    try {
      const res = await this.data.deleteRuns({ ids });
      this.picked.set(new Set());
      const skipped = res.skipped.length ? ` ${res.skipped.length} couldn't be: ${res.skipped[0].reason}` : '';
      this.toast.show(`Deleted ${res.deleted} run${res.deleted === 1 ? '' : 's'}.${skipped}`);
      if (this.selectedId() && ids.includes(this.selectedId()!)) void this.router.navigate(['/runs'], { queryParamsHandling: 'preserve' });
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.deleting.set(false);
    }
  }
  readonly list = computed(() => {
    const sel = this.selected();
    if (!sel.size) return this.scoped();
    const tests = CHIPS.filter((c) => sel.has(c.key)).map((c) => c.test);
    const hits = this.scoped().filter((r) => tests.some((t) => t(r, this.data)));
    // In a filtered view, flagged runs come first (stable, so newest-first holds within each group).
    return [...hits.filter((r) => r.flagged), ...hits.filter((r) => !r.flagged)];
  });

  constructor() {
    if (this.data.routines() === null) this.data.loadRoutines();
    effect((onCleanup) => {
      const el = this.layout()?.nativeElement;
      if (!el) return;
      const ro = new ResizeObserver(() => this.layoutW.set(el.getBoundingClientRect().width));
      ro.observe(el);
      onCleanup(() => ro.disconnect());
    });
    // Open the newest run when none is selected (replaceUrl so Back still works). Not on a small
    // screen: there the list and the run take turns, and /runs is the list ("All runs" goes back to it).
    // Decided once, at the screen size the page loaded with: rotating or resizing doesn't change it,
    // so turning a phone after "All runs" doesn't open a run again.
    const autoOpen = !untracked(this.small);
    effect(() => {
      if (this.id() || !autoOpen) return;
      const first = this.list()[0] || this.data.activityRuns()[0];
      if (first) this.router.navigate(['/runs', first.id], { replaceUrl: true, queryParamsHandling: 'preserve' });
    });
    // Small screens: a run opened from further down the list starts at its top (the router doesn't
    // restore scroll). Only on opening a run: "All runs" back to the list leaves the page where it is.
    effect(() => {
      if (this.selectedId() && untracked(this.small)) untracked(() => window.scrollTo({ top: 0 }));
    });
  }

  dragStart(e: PointerEvent): void {
    const el = this.layout()?.nativeElement;
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
    const left = el.getBoundingClientRect().left;
    const move = (ev: PointerEvent) => this.setWidth(ev.clientX - left);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      el.classList.remove('dragging');
      this.saveWidth();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  /** Arrow keys move the handle 24px (Shift: 96px); Home/End go to the narrowest and widest. */
  onSplitKey(e: KeyboardEvent): void {
    const step = e.shiftKey ? 96 : 24;
    const cur = this.currentPx();
    const to = e.key === 'ArrowLeft' ? cur - step : e.key === 'ArrowRight' ? cur + step : e.key === 'Home' ? 0 : e.key === 'End' ? Infinity : null;
    if (to === null) return;
    e.preventDefault();
    this.setWidth(to);
    this.saveWidth();
  }

  resetWidth(): void {
    if (this.dock.host()) this.askingShare.set(ASKING_W_DEFAULT); else this.historyPx.set(HISTORY_W_DEFAULT);
    this.saveWidth();
  }

  private currentPx(): number {
    const w = this.layout()?.nativeElement.getBoundingClientRect().width || 0;
    return this.dock.host() ? this.askingShare() * w : this.historyPx();
  }

  /** Clamped so both columns stay usable: the left at least 280px, the run at least 420px. */
  private setWidth(px: number): void {
    const w = this.layout()?.nativeElement.getBoundingClientRect().width || 0;
    if (!w) return;
    const clamped = Math.round(Math.max(LEFT_MIN_PX, Math.min(px, w - SPLIT_PX - RUN_MIN_PX)));
    if (this.dock.host()) this.askingShare.set(clamped / w); else this.historyPx.set(clamped);
  }

  private saveWidth(): void {
    lsSet(HISTORY_W_KEY, String(this.historyPx()));
    lsSet(ASKING_W_KEY, this.askingShare().toFixed(4));
  }

  /** The run dialog on an empty prompt, as from Home: a new run, not a reply to the open one. */
  newSession(): void { this.launch.open({ title: 'New session', prompt: '', focusPrompt: true }); }

  toggle(key: string): void {
    const s = new Set(this.selected());
    if (s.has(key)) s.delete(key); else s.add(key);
    this.setFilter([...s]);
  }

  /** Kept in localStorage too, for the next visit without ?routine=. */
  setRoutine(id: string): void {
    lsSet(ROUTINE_KEY, id);
    this.router.navigate([], { relativeTo: this.route, queryParams: { routine: id || null }, queryParamsHandling: 'merge', replaceUrl: true });
  }


  setBot(id: string): void {
    this.router.navigate([], { relativeTo: this.route, queryParams: { bot: id || null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  clearFilter(key: 'routine' | 'bot' | 'autonomous'): void {
    if (key === 'routine') this.setRoutine('');
    else if (key === 'bot') this.setBot('');
    else this.setAutonomous(false);
  }

  setQuery(q: string): void {
    this.q.set(q);
    this.router.navigate([], { relativeTo: this.route, queryParams: { q: q.trim() ? q : null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  /** Kept in localStorage and the URL, like the status chips. */
  setAutonomous(on: boolean): void {
    lsSet(AUTONOMOUS_KEY, on ? '1' : '');
    this.router.navigate([], { relativeTo: this.route, queryParams: { autonomous: on ? '1' : null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  /** Keeps the choice in localStorage and the URL (bookmarkable). The open run stays open even if filtered out. */
  setFilter(keys: string[]): void {
    const s = new Set(keys.filter((k) => KEYS.has(k)));
    this.selected.set(s);
    const csv = CHIPS.map((c) => c.key).filter((k) => s.has(k)).join(',');
    lsSet('dash.runs.status', csv);
    this.router.navigate([], { relativeTo: this.route, queryParams: { status: csv || null }, queryParamsHandling: 'merge', replaceUrl: true });
  }
}
