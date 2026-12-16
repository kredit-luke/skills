import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { AgentId, BotsResponse, BotView, RunMeta } from '../../../../../shared/api';
import { agentLabel } from '../../core/agents';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { LaunchService } from '../../core/launch.service';
import { ToastService } from '../../core/toast.service';
import { AgentFieldsComponent } from '../../shared/agent-fields.component';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { BOT_ICONS, IconComponent } from '../../shared/icon.component';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { BOT_COLORS, type BotDraft, blankBot, botDraftFrom, botDraftToInput, jiraWatchLabel, llmSummary, sizeLabel } from './bots.util';

/** An icon picked on the form that isn't saved yet: an upload, or one Claude drew. */
interface PendingIcon { blob: Blob; url: string }

/**
 * Bots: named agents with their own instructions, LLM, color and icon. Yours are created and
 * changed here (.claude/ledger/bots); the team's (.claude/dashboard/bots) are added through a
 * PR and show read-only. Message opens Ask as the bot; its schedules are routines on Loops.
 * ?new=1 opens the form, ?edit=<id> opens it on one of yours.
 */
@Component({
  selector: 'dash-bots',
  imports: [FormsModule, RouterLink, PageHeaderComponent, AgentFieldsComponent, BotAvatarComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './bots.component.scss',
  template: `
    <dash-page-header eyebrow="AI" title="Bots"
      sub="Named agents with their own instructions, model, color and icon. Message one to give it work, or ask it to do something on a schedule. Each bot remembers what it has handled between runs." />

    <div class="panel">
      <div class="panel-h">
        <h2>{{ draft() ? (draft()!.id ? 'Edit ' + draft()!.name : 'New bot') : 'Bots' }}</h2>
        @if (!draft()) {
          <span class="head-acts">
            <a class="btn sm" routerLink="/ask" [queryParams]="{ builder: 1 }" title="Say what it should do; Claude asks what it needs and proposes the bot">Build with Claude</a>
            <button class="btn sm primary" (click)="openNew()">New bot</button>
          </span>
        }
      </div>

      @if (draft(); as d) {
        <form class="form bot-form" (ngSubmit)="save()">
          <div class="full preview">
            <dash-bot-avatar [bot]="look()" [size]="48" />
            <div>
              <div class="t">{{ d.name || 'Your bot' }}</div>
              <div class="h">{{ d.description || 'What it does, in a line' }}</div>
            </div>
          </div>
          <label>Name <input name="name" [(ngModel)]="d.name" (ngModelChange)="touch()" maxlength="40" required placeholder="Jira watch" /></label>
          <label>Description <input name="description" [(ngModel)]="d.description" (ngModelChange)="touch()" maxlength="200" placeholder="Items waiting on my answer" /></label>

          <div class="full field">
            <span class="fl">Color</span>
            <div class="swatches">
              @for (c of colors; track c) {
                <button type="button" class="swatch" [style.background]="c" [class.on]="d.color === c" (click)="d.color = c; touch()" [attr.aria-label]="'Color ' + c"></button>
              }
              <label class="custom" title="Any color"><input type="color" name="color" [(ngModel)]="d.color" (ngModelChange)="touch()" /></label>
            </div>
          </div>

          <div class="full field">
            <span class="fl">Icon</span>
            <div class="icons">
              @for (i of icons; track i) {
                <button type="button" class="ico" [class.on]="!hasImage() && d.icon === i" (click)="pickIcon(i)" [attr.aria-label]="i"><dash-icon [name]="i" /></button>
              }
            </div>
            <div class="icon-acts">
              <!-- A button, not a label: the form's label styles (caps, mono) would apply to it. -->
              <input #iconFile type="file" accept="image/png,image/webp,image/svg+xml" (change)="upload($event)" hidden />
              <button type="button" class="btn sm" (click)="iconFile.click()">Upload image</button>
              <button type="button" class="btn sm" (click)="generate()" [disabled]="generating() || !d.name.trim()" [title]="d.name.trim() ? 'Claude draws an icon from the name and what the bot does' : 'Name the bot first'">
                {{ generating() ? 'Drawing…' : 'Generate with Claude' }}
              </button>
              @if (hasImage()) { <button type="button" class="btn sm ghost" (click)="clearImage()">Use the built-in icon</button> }
              <span class="hint-inline">PNG, WebP or SVG up to 256 KB. It shows on the bot's color.</span>
            </div>
          </div>

          <dash-agent-fields [(agent)]="agent" [(modelId)]="model" [(effort)]="effort" />
          <label>Workspace
            <select name="workspace" [(ngModel)]="d.workspace">
              <option value="">Default (main)</option>
              @for (w of workspaces(); track w.slug) { <option [value]="w.slug">{{ w.name }}</option> }
            </select>
          </label>
          <label>What it may do
            <select name="access" [(ngModel)]="d.access">
              <option value="plan">Read and answer only (plan mode)</option>
              <option value="auto">Make changes, asking for anything risky</option>
              <option value="acceptEdits">Make changes, accepting file edits</option>
            </select>
          </label>
          <label class="full">Instructions
            <textarea name="instructions" rows="9" [(ngModel)]="d.instructions" required
              placeholder="What the bot is for and how it works. E.g. Find Jira issues in KREDIT that are waiting on my answer (I'm mentioned in the last comment, or they're assigned to me in Ticket Review), summarise each in a line with its link, and say which are oldest. Don't change anything in Jira."></textarea>
          </label>
          <div class="full field">
            <span class="fl">Jira trigger <span class="opt">optional</span></span>
            <div class="jira-row">
              <textarea name="jql" rows="2" [(ngModel)]="d.jql" maxlength="2000" aria-label="Jira search (JQL)"
                placeholder='e.g. assignee = currentUser() AND status = "Waiting for Answer"'></textarea>
              <label class="every">Every
                <select name="jiraEvery" [(ngModel)]="d.jiraEvery" [disabled]="!d.jql.trim()">
                  @for (m of everyOptions; track m) { <option [ngValue]="m">{{ m < 60 ? m + ' min' : m / 60 + ' h' }}</option> }
                </select>
              </label>
            </div>
            <span class="hint-inline">The dashboard runs this search and starts a run of the bot when an issue joins the results or one in them changes. What already matches when you save doesn't count.</span>
          </div>
          <p class="full note">The instructions go into every run the bot does, with its memory file, which it reads first and updates last. To schedule it, message the bot ("every weekday at 9, …") or add a routine for it on the Loops page.</p>
          <div class="full form-foot">
            <span class="form-err">{{ error() }}</span>
            <span class="acts">
              <button type="button" class="btn sm ghost" (click)="cancel()">Cancel</button>
              <button type="submit" class="btn sm primary" [disabled]="saving()">{{ d.id ? 'Save' : 'Create bot' }}</button>
            </span>
          </div>
        </form>
      }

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
              <a class="btn sm primary" routerLink="/ask" [queryParams]="{ bot: b.id }" [class.disabled]="!!b.problem">Message</a>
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
export class BotsComponent implements OnInit, OnDestroy {
  readonly data = inject(DataService);
  private readonly api = inject(ApiService);
  private readonly launch = inject(LaunchService);
  private readonly toast = inject(ToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly colors = BOT_COLORS;
  readonly everyOptions = [2, 5, 10, 15, 30, 60, 240, 1440];
  readonly icons = BOT_ICONS;
  readonly draft = signal<BotDraft | null>(null);
  /** Agent, model and effort live outside the draft: the shared fields component binds them. */
  readonly agent = signal<AgentId>('claude');
  readonly model = signal('');
  readonly effort = signal('');
  readonly error = signal('');
  readonly saving = signal(false);
  readonly generating = signal(false);
  readonly busy = signal<string | null>(null);
  /** An icon picked but not saved yet; `removeImage`: the saved one goes when the form is saved. */
  readonly pending = signal<PendingIcon | null>(null);
  private readonly removeImage = signal(false);
  /** Bumped when the draft (edited in place) changes what the preview shows. */
  private readonly version = signal(0);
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
  readonly workspaces = computed(() => this.data.deck()?.workspaces || [{ slug: 'main', name: 'main' }]);
  /** The bot being edited as it's saved now (for its current icon). */
  private readonly saved = computed(() => this.bots().find((b) => b.id === this.draft()?.id) || null);
  readonly hasImage = computed(() => !!this.pending() || (!!this.saved()?.iconUrl && !this.removeImage()));
  /** The preview's look: the draft's color and icon, with the image picked or saved. */
  readonly look = computed(() => {
    this.version();
    const d = this.draft();
    const image = this.pending()?.url || (this.removeImage() ? null : this.saved()?.iconUrl) || null;
    return { color: d?.color || '#6366f1', icon: d?.icon, iconUrl: image };
  });

  ngOnInit(): void {
    this.data.loadBots();
    if (this.data.routines() === null) this.data.loadRoutines();
    if (!this.data.deck()) this.data.loadDeck();
    const q = this.route.snapshot.queryParamMap;
    const editId = q.get('edit');
    if (q.get('new')) this.openNew();
    else if (editId) this.editWanted.set(editId);
  }

  ngOnDestroy(): void { this.setPending(null); }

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
  touch(): void { this.version.update((n) => n + 1); }

  openNew(): void {
    this.reset();
    const d = blankBot(this.launch.agent());
    this.agent.set(d.agent);
    this.model.set('');
    this.effort.set('');
    this.draft.set(d);
  }

  edit(b: BotView): void {
    this.reset();
    const d = botDraftFrom(b);
    this.agent.set(d.agent);
    this.model.set(d.model);
    this.effort.set(d.effort);
    this.draft.set(d);
  }

  cancel(): void {
    this.reset();
    this.draft.set(null);
    if (this.route.snapshot.queryParamMap.keys.length) void this.router.navigate([], { queryParams: {} });
  }

  private reset(): void {
    this.error.set('');
    this.setPending(null);
    this.removeImage.set(false);
  }

  private setPending(p: PendingIcon | null): void {
    const old = this.pending();
    if (old) URL.revokeObjectURL(old.url);
    this.pending.set(p);
  }

  pickIcon(name: string): void {
    const d = this.draft()!;
    d.icon = name;
    this.clearImage();
  }

  clearImage(): void {
    this.setPending(null);
    if (this.saved()?.iconUrl) this.removeImage.set(true);
    this.touch();
  }

  upload(e: Event): void {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 256 * 1024) { this.error.set('An icon can be up to 256 KB.'); return; }
    if (!/^image\/(png|webp|svg\+xml)$/.test(file.type)) { this.error.set('An icon is a PNG, WebP or SVG image.'); return; }
    this.error.set('');
    this.setPending({ blob: file, url: URL.createObjectURL(file) });
  }

  async generate(): Promise<void> {
    const d = this.draft();
    if (!d || !d.name.trim()) return;
    this.generating.set(true);
    this.error.set('');
    try {
      const res = await this.api.post<{ svg: string }>('/api/bots/icon-generate', { name: d.name, description: d.description, instructions: d.instructions });
      // The form was closed or switched to another bot while Claude drew: this icon isn't for it.
      if (this.draft() !== d) return;
      const blob = new Blob([res.svg], { type: 'image/svg+xml' });
      this.setPending({ blob, url: URL.createObjectURL(blob) });
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.generating.set(false);
    }
  }

  async save(): Promise<void> {
    const d = this.draft();
    if (!d) return;
    d.agent = this.agent();
    d.model = this.model();
    d.effort = this.effort();
    // What to do with the icon is read now: the form can change while the requests are out.
    const p = this.pending();
    const removeImage = this.removeImage();
    const isNew = !d.id;
    this.error.set('');
    this.saving.set(true);
    try {
      const res = await this.api.post<BotsResponse & { bot: { id: string } }>('/api/bots', { bot: botDraftToInput(d) });
      // From here on the draft is that bot: a retry after a failed icon upload saves it, not a second new one.
      d.id = res.bot.id;
      this.data.applyBots(res);
      // The icon goes once the bot exists (a new one has no folder before).
      if (p) this.data.applyBots(await this.api.upload<BotsResponse>(`/api/bots/${d.id}/icon`, p.blob));
      else if (removeImage) this.data.applyBots(await this.api.post<BotsResponse>(`/api/bots/${d.id}/icon-remove`));
      this.toast.show(isNew ? `Created ${d.name.trim()}` : 'Bot saved');
      if (this.draft() === d) this.cancel();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.saving.set(false);
    }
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
