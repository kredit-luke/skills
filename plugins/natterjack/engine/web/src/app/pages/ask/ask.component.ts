import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal, linkedSignal, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import type { AgentId, BotView, LaunchRequest, RunMeta } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { agentLabel, defaultsFor } from '../../core/agents';
import { LaunchService } from '../../core/launch.service';
import { ToastService } from '../../core/toast.service';
import { SlashInputComponent } from '../../shared/slash-input.component';
import { AgentFieldsComponent } from '../../shared/agent-fields.component';
import { AttachComponent } from '../../shared/attach.component';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { IconComponent } from '../../shared/icon.component';
import { NO_BOT, runSnippet, runStatus } from '../../shared/run-status';
import { relTime } from '../../core/util';
import { botReadOnly, llmSummary } from '../bots/bots.util';

const DOCS_PREF = 'dash.ask.docs';
function readDocsPref(): string[] {
  try { const v = JSON.parse(localStorage.getItem(DOCS_PREF) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

/**
 * Ask: a question box that starts a run, in plan mode (read-only) by default.
 */
@Component({
  selector: 'dash-ask',
  imports: [RouterLink, IconComponent, AttachComponent, SlashInputComponent, AgentFieldsComponent, BotAvatarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './ask.component.scss',
  template: `
    <div class="chat">
      <div class="who">
        <span class="page-ic" aria-hidden="true"><dash-icon [name]="builder() ? 'bot' : 'ask'" /></span>
        <h1>{{ builder() ? 'Build a bot with Claude' : 'Ask about the workspace' }}</h1>
        <p class="desc">{{ builder()
          ? 'Say what the bot should do. Claude asks what it needs to know, then proposes the bot on the run page; nothing is saved until you click Create bot.'
          : 'Starts a run in the repo with the agent you pick, read-only unless you turn plan mode off.' }}</p>
      </div>

      <form class="panel box" (submit)="$event.preventDefault(); submit()"
        (paste)="att.paste($event)" (dragover)="att.dragOver($event)" (drop)="att.drop($event)">
        <dash-slash-input [multiline]="true" [rows]="3" [value]="q()" (valueChange)="onInput($event)" (keys)="onKey($event)" [autofocus]="true"
          [placeholder]="builder() ? 'e.g. Every weekday morning, check Jira for issues waiting on my answer and list them with links' : api.copy('askPlaceholder', 'e.g. How does sign-in work, end to end? Where is the session timeout set?')" />
        <dash-attach #att />
        <div class="ask-opts">
          <select class="ws" (change)="ws.set($any($event.target).value)" aria-label="Workspace" title="Workspace">
            @for (w of data.deck()?.workspaces || []; track w.slug) { <option [value]="w.slug" [selected]="w.slug === ws()">{{ w.name }}</option> }
          </select>
          @if (bots().length && !builder()) {
            <span class="bot-sel">
              @if (bot(); as b) { <dash-bot-avatar [bot]="b" [size]="22" /> }
              <select (change)="onPickBot($any($event.target).value)" aria-label="Ask as a bot" title="Ask as a bot">
                <option value="" [selected]="!botId()">No bot</option>
                @for (b of bots(); track b.id) { <option [value]="b.id" [selected]="b.id === botId()">As {{ b.name }}</option> }
              </select>
            </span>
          }
          @if (bot(); as b) {
            <!-- A bot brings its own LLM, effort and access: change them on the bot, not per message. -->
            <span class="bot-llm" title="Set on the bot">{{ botSummary(b) }} · <a [routerLink]="['/bots', b.id]">bot page</a></span>
          } @else {
            <dash-agent-fields [(agent)]="agent" [(modelId)]="model" [(effort)]="effort" />
          }
          @if (!bot()) {
            <label class="chk" title="The agent can read and answer but not change anything until this is off.">
              <input type="checkbox" [checked]="planMode()" (change)="planMode.set($any($event.target).checked)"> Plan mode (read-only)
            </label>
          }
          @for (s of docSources(); track s.key) {
            <label class="chk" [title]="'The agent searches ' + s.name + ' through its connector and cites the pages it uses'">
              <input type="checkbox" [checked]="useDocs().has(s.key)" (change)="toggleDocs(s.key, $any($event.target).checked)"> Use {{ s.name }}
            </label>
          }
          <span class="grow"></span>
          <span class="form-err">{{ error() }}</span>
          <button class="btn primary" type="submit" [disabled]="busy() || att.uploading() || !q().trim()">{{ busy() ? 'Starting…' : builder() ? 'Start' : 'Ask' }}</button>
        </div>
      </form>
      <div class="hint">Enter to {{ builder() ? 'start' : 'ask' }} · Shift+Enter for a new line. {{ builder() ? '' : planMode() ? 'Read-only: the agent can look things up but not change anything.' : 'Plan mode is off: this run can make changes right away.' }}</div>

      @if (!builder()) {
        <div class="recent">
          <div class="recent-h"><h2>Recent questions</h2><span class="grow"></span>
            @if (recent().length) { <a routerLink="/runs" [queryParams]="{ bot: noBot, status: '' }">See all runs →</a> }
          </div>
          @for (r of recent(); track r.id) {
            <a class="run" [routerLink]="['/runs', r.id]">
              <span class="sdot" [class]="'sdot ' + status(r).dot" [title]="status(r).label"></span>
              <span class="main"><span class="t">{{ r.label }}</span>@if (snippet(r); as s) { <span class="s">{{ s }}</span> }</span>
              <span class="when">{{ when(r) }}</span>
            </a>
          } @empty {
            <div class="empty">Nothing asked yet. Your questions show here.</div>
          }
        </div>
      }
    </div>
  `,
})
export class AskComponent implements OnInit {
  readonly data = inject(DataService);
  readonly api = inject(ApiService);
  private readonly launch = inject(LaunchService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  readonly q = signal('');
  readonly ws = signal('main');
  // Start on the default model/effort (and follow it once deck.json loads); a change is for this question only.
  /** The agent picked last (or the workspace's), on its default model/effort; a change is for this question only. */
  readonly agent = linkedSignal(() => this.launch.agent());
  private readonly agentDefaults = computed(() => defaultsFor((this.data.agents() || []).find((a) => a.id === this.agent()) || null, { model: this.launch.model(), effort: this.launch.effort() }));
  readonly model = linkedSignal(() => this.agentDefaults().model);
  readonly effort = linkedSignal(() => this.agentDefaults().effort);
  readonly planMode = signal(true);
  /** Ask as this bot (?bot=<id>, the Bots page's Message): its instructions and memory go with the question. */
  readonly botId = signal('');
  /** ?builder (the Bots page's Build with Claude): the run works out a new bot and proposes it. */
  // Read live: the sidebar's Ask link goes to /ask on this same component, which leaves builder mode.
  private readonly params = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly builder = computed(() => this.params().has('builder'));
  readonly bots = computed<BotView[]>(() => (this.data.bots() || []).filter((b) => !b.problem));
  readonly bot = computed(() => this.bots().find((b) => b.id === this.botId()) || null);
  /** Searchable docs sources (Confluence, …): ticked ones are remembered in this browser. */
  readonly docSources = computed(() => this.data.docSites().filter((s) => s.searchable));
  readonly useDocs = signal<ReadonlySet<string>>(new Set(readDocsPref()));
  /** Your latest questions (Ask runs no bot did), newest first, from the loaded runs. */
  readonly recent = computed(() => this.data.activityRuns().filter((r) => r.trigger === 'ask' && !r.botId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 6));
  readonly noBot = NO_BOT;
  status(r: RunMeta) { return runStatus(r); }
  when(r: RunMeta): string { return relTime(r.endedAt || r.turnStartedAt || r.startedAt); }
  snippet(r: RunMeta): string { return runSnippet(r); }
  readonly busy = signal(false);
  readonly error = signal('');
  private readonly att = viewChild<AttachComponent>('att');

  ngOnInit(): void {
    const q = this.route.snapshot.queryParamMap.get('q');
    if (q) this.q.set(q);
    const bot = this.route.snapshot.queryParamMap.get('bot');
    if (bot) {
      this.botId.set(bot);
      // The bot's settings fill the fields once the list is here.
      void this.data.loadBots().then(() => { if (this.botId() === bot) this.pickBot(bot); });
    } else if (this.data.bots() === null) this.data.loadBots();
    if (!this.data.docSites().length) this.data.loadDocs();
  }

  toggleDocs(key: string, on: boolean): void {
    const s = new Set(this.useDocs());
    if (on) s.add(key); else s.delete(key);
    this.useDocs.set(s);
    try { localStorage.setItem(DOCS_PREF, JSON.stringify([...s])); } catch { /* private window */ }
  }

  botSummary(b: BotView): string { return llmSummary(b, agentLabel) + (botReadOnly(b) ? ' · read-only' : ''); }

  /** Ask as a bot: its agent, model, effort and read-only setting fill the fields (still changeable). */
  pickBot(id: string): void {
    this.botId.set(id);
    const b = this.bots().find((x) => x.id === id);
    // Back to no bot: Ask's own default, read-only.
    if (!b) { this.planMode.set(true); return; }
    // A bot with no agent runs on the deck's default agent, as the server does: not the one picked last.
    this.agent.set((b.agent || (this.data.deck()?.defaults as { agent?: AgentId } | undefined)?.agent || 'claude') as AgentId);
    this.model.set(b.model || '');
    this.effort.set(b.effort || '');
    this.planMode.set(botReadOnly(b));
    this.ws.set(b.workspace || 'main');
  }

  /** The bot picker, kept in the URL (?bot=) so a reload or a search keeps it. */
  onPickBot(id: string): void {
    this.pickBot(id);
    void this.router.navigate([], { queryParams: { bot: id || null }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  onInput(v: string): void {
    this.q.set(v);
    this.error.set('');
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.submit(); }
  }

  async submit(): Promise<void> {
    const q = this.q().trim();
    if (!q || this.busy()) return;
    const att = this.att();
    if (att?.uploading()) { this.error.set('Wait for the files to finish uploading.'); return; }
    // No budgetUsd: the server applies a cap only when it's turned on in Settings.
    const bot = this.builder() ? null : this.bot();
    // As a bot, only the workspace goes with the message: the server takes the LLM, effort and access from the bot.
    const body: LaunchRequest = bot
      ? { prompt: q, workspace: this.ws(), botId: bot.id, trigger: 'bot', attachments: att?.ids() || [] }
      : { prompt: q, workspace: this.ws(), agent: this.agent(), model: this.model(), effort: this.effort() as LaunchRequest['effort'], planMode: this.planMode(), permissionMode: 'auto', trigger: 'ask', attachments: att?.ids() || [] };
    if (this.builder()) { body.botBuilder = true; body.label = 'New bot: ' + q.split('\n')[0].slice(0, 60); }
    const docs = [...this.useDocs()].filter((k) => this.docSources().some((s) => s.key === k));
    if (docs.length) body.docSources = docs;
    this.busy.set(true);
    try {
      const res = await this.api.post<{ run: RunMeta }>('/api/runs', body);
      att?.clear();
      this.data.upsertRun(res.run);
      this.toast.show('Asked: ' + res.run.label);
      this.router.navigate(['/runs', res.run.id]);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}

