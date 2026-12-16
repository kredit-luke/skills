import { ChangeDetectionStrategy, Component, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { BotsResponse, BotView, RunMeta } from '../../../../../shared/api';
import { agentLabel } from '../../core/agents';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { ToastService } from '../../core/toast.service';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { BotFormComponent } from './bot-form.component';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { jiraWatchLabel, llmSummary, sizeLabel } from './bots.util';

/**
 * Bots: named agents with their own instructions, LLM, color and icon. Yours are created and
 * changed here (.claude/ledger/bots); the team's (.claude/dashboard/bots) are added through a
 * PR and show read-only. Message opens the bot's page (bot-chat); its schedules are routines on Loops.
 * ?new=1 opens the form, ?edit=<id> opens it on one of yours.
 */
@Component({
  selector: 'dash-bots',
  imports: [RouterLink, PageHeaderComponent, BotAvatarComponent, BotFormComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './bots.component.scss',
  template: `
    <dash-page-header eyebrow="AI" title="Bots"
      sub="Named agents with their own instructions, model, color and icon. Message one to give it work, or ask it to do something on a schedule. Each bot remembers what it has handled between runs." />

    <div class="panel">
      <div class="panel-h">
        <h2>{{ form() ? (form()!.bot ? 'Edit ' + form()!.bot!.name : 'New bot') : 'Bots' }}</h2>
        @if (!form()) {
          <span class="head-acts">
            <a class="btn sm" routerLink="/ask" [queryParams]="{ builder: 1 }" title="Say what it should do; Claude asks what it needs and proposes the bot">Build with Claude</a>
            <button class="btn sm primary" (click)="openNew()">New bot</button>
          </span>
        }
      </div>
      <!-- Keyed on the open request: Edit on another bot while the form is open starts it afresh. -->
      @for (f of formList(); track f) { <dash-bot-form [bot]="f.bot" (done)="closeForm()" /> }

      <div class="cards">
        @for (b of bots(); track b.id) {
          <div class="card" [style.border-left-color]="b.color">
            <div class="card-h">
              <dash-bot-avatar [bot]="b" [size]="40" />
              <div class="main">
                <div class="t">{{ b.name }} <span class="tag">{{ b.source === 'team' ? 'team' : 'yours' }}</span></div>
                @if (b.description) { <div class="h">{{ b.description }}</div> }
              </div>
            </div>
            <div class="h">{{ llm(b) }}{{ b.planMode ? ' · read-only' : '' }}</div>
            <div class="h">
              {{ schedulesOf(b.id) === 1 ? '1 schedule' : schedulesOf(b.id) + ' schedules' }}
              · {{ b.memoryBytes ? 'remembers ' + size(b.memoryBytes) : 'no memory yet' }}
            </div>
            @if (b.jira && b.jiraWatch; as w) {
              <div class="h jira" [title]="b.jira.jql">
                {{ jiraLabel(b.jira.everyMinutes, w) }}
                @if (w.lastRunId) { · <a [routerLink]="['/runs', w.lastRunId]">last run</a> }
                <button class="link" (click)="setJira(b, !w.on)" [disabled]="busy() === b.id">{{ w.on ? 'Turn off' : 'Turn on' }}</button>
              </div>
              @if (w.on && w.error) { <div class="h bad">Jira: {{ w.error }}</div> }
            }
            @if (b.problem) { <div class="h bad">Can't run: {{ b.problem }}</div> }
            <div class="acts">
              <a class="btn sm primary" [routerLink]="['/bots', b.id]" [class.disabled]="!!b.problem">Message</a>
              <a class="btn sm" routerLink="/loops" [queryParams]="{ bot: b.id }" title="Its schedules (routines run by this bot)">Schedules</a>
              <a class="btn sm" routerLink="/runs" [queryParams]="{ bot: b.id, status: '' }" title="Everything it has done: your messages and its scheduled runs">History</a>
              @if (b.source === 'personal') { <button class="btn sm ghost" (click)="edit(b)">Edit</button> }
              @if (b.source === 'personal' && !b.problem) {
                <button class="btn sm ghost" (click)="share(b)" [disabled]="busy() === b.id" title="Open a pull request that adds it to the team's bots (.claude/dashboard/bots)">Share to team</button>
              }
              @if (b.memoryBytes) { <button class="btn sm ghost" (click)="clearMemory(b)" [disabled]="busy() === b.id">Clear memory</button> }
              @if (b.source === 'personal') { <button class="btn sm ghost danger" (click)="remove(b)" [disabled]="busy() === b.id">Delete</button> }
            </div>
          </div>
        } @empty {
          @if (data.bots() !== null) {
            <div class="empty">No bots yet. A bot is a named agent you can message, schedule and come back to: create one with <b>New bot</b>, or let Claude work it out with you with <b>Build with Claude</b>.</div>
          } @else { <div class="empty">Loading…</div> }
        }
      </div>
      <div class="hint">Yours are in <code>.claude/ledger/bots</code> on this machine. Team bots are in <code>.claude/dashboard/bots</code> and change through a pull request; each person's memory of a team bot stays their own.</div>
    </div>
  `,
})
export class BotsComponent implements OnInit {
  readonly data = inject(DataService);
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly busy = signal<string | null>(null);
  /** The form, open on a bot of yours (`bot`) or a new one (null); null when it's shut. */
  readonly form = signal<{ bot: BotView | null } | null>(null);
  /** ?edit=<id>: opened once that bot is in the list (from the stream or a load, whichever comes first). */
  private readonly editWanted = signal<string | null>(null);

  constructor() {
    effect(() => {
      const id = this.editWanted();
      const b = id ? this.bots().find((x) => x.id === id && x.source === 'personal') : null;
      if (b) untracked(() => { this.editWanted.set(null); this.edit(b); });
    });
  }

  readonly bots = computed(() => this.data.bots() || []);
  readonly formList = computed(() => { const f = this.form(); return f ? [f] : []; });

  ngOnInit(): void {
    this.data.loadBots();
    if (this.data.routines() === null) this.data.loadRoutines();
    if (!this.data.deck()) this.data.loadDeck();
    const q = this.route.snapshot.queryParamMap;
    const editId = q.get('edit');
    if (q.get('new')) this.openNew();
    else if (editId) this.editWanted.set(editId);
  }


  llm(b: BotView): string { return llmSummary(b, agentLabel); }
  size(n: number): string { return sizeLabel(n); }
  jiraLabel(every: number, w: NonNullable<BotView['jiraWatch']>): string {
    return jiraWatchLabel(every, w, (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  }

  /** Turn its Jira trigger on or off on this dashboard (a team bot's starts off). On reads what matches now. */
  async setJira(b: BotView, on: boolean): Promise<void> {
    this.busy.set(b.id);
    try {
      this.data.applyBots(await this.api.post<BotsResponse>(`/api/bots/${b.id}/jira`, { on }));
      this.toast.show(on ? `${b.name} is watching Jira` : `${b.name} stopped watching Jira`);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(null);
    }
  }
  schedulesOf(id: string): number { return (this.data.routines() || []).filter((r) => r.bot === id).length; }
  openNew(): void { this.form.set({ bot: null }); }
  edit(b: BotView): void { this.form.set({ bot: b }); }
  closeForm(): void {
    this.form.set(null);
    if (this.route.snapshot.queryParamMap.keys.length) void this.router.navigate([], { queryParams: {} });
  }

  private async act(b: BotView, action: 'delete' | 'clear-memory', done: string): Promise<void> {
    this.busy.set(b.id);
    try {
      this.data.applyBots(await this.api.post<BotsResponse>(`/api/bots/${b.id}/${action}`));
      if (action === 'delete') this.data.loadRoutines();
      this.toast.show(done);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(null);
    }
  }

  /** Share to team: a run opens the pull request (it lands on the run page, where its link shows). */
  async share(b: BotView): Promise<void> {
    if (!confirm(`Open a pull request that adds ${b.name} to the team's bots? Its memory stays yours. Once it merges, everyone has it.`)) return;
    this.busy.set(b.id);
    try {
      const res = await this.api.post<{ run: RunMeta }>(`/api/bots/${b.id}/share`);
      this.data.upsertRun(res.run);
      this.toast.show('Started: the run opens the pull request');
      void this.router.navigate(['/runs', res.run.id]);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(null);
    }
  }

  clearMemory(b: BotView): Promise<void> {
    if (!confirm(`Clear what ${b.name} remembers? Its next run starts from its instructions alone.`)) return Promise.resolve();
    return this.act(b, 'clear-memory', 'Memory cleared');
  }

  remove(b: BotView): Promise<void> {
    const n = this.schedulesOf(b.id);
    if (!confirm(`Delete ${b.name}, its memory${n ? ` and its ${n === 1 ? 'schedule' : n + ' schedules'}` : ''}? Its past runs stay.`)) return Promise.resolve();
    return this.act(b, 'delete', 'Bot deleted');
  }
}
