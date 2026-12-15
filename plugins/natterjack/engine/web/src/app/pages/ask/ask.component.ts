import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal, linkedSignal, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import type { AgentId, BotView, LaunchRequest, RunMeta, SearchResponse, SearchResult } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { agentLabel, defaultsFor } from '../../core/agents';
import { LaunchService } from '../../core/launch.service';
import { markTerms } from '../../core/markdown';
import { ToastService } from '../../core/toast.service';
import { TrustedHtmlPipe } from '../../core/trusted-html.pipe';
import { askPrompt } from '../../shared/ask-prompt';
import { SlashInputComponent } from '../../shared/slash-input.component';
import { AgentFieldsComponent } from '../../shared/agent-fields.component';
import { AttachComponent } from '../../shared/attach.component';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { RunRowComponent } from '../../shared/run-row.component';
import { llmSummary } from '../bots/bots.util';

const DOCS_PREF = 'dash.ask.docs';
function readDocsPref(): string[] {
  try { const v = JSON.parse(localStorage.getItem(DOCS_PREF) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

/**
 * Ask: a question box that starts a run, in plan mode (read-only) by default. While
 * you type, a free local search shows the files Claude will be pointed at as starting points.
 */
@Component({
  selector: 'dash-ask',
  imports: [RouterLink, PageHeaderComponent, TrustedHtmlPipe, RunRowComponent, AttachComponent, SlashInputComponent, AgentFieldsComponent, BotAvatarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './ask.component.scss',
  template: `
    <dash-page-header eyebrow="Ask" title="Ask about the workspace" sub="Starts a run in the repo with the agent you pick. Plan mode (read-only) is on by default — turn it off below, or later from the run, if it should make changes." />
    <div class="ask-layout">
      <div class="col">
        <form class="panel ask-box" (submit)="$event.preventDefault(); submit()"
          (paste)="att.paste($event)" (dragover)="att.dragOver($event)" (drop)="att.drop($event)">
          <dash-slash-input [multiline]="true" [rows]="5" [value]="q()" (valueChange)="onInput($event)" (keys)="onKey($event)" [autofocus]="true"
            [placeholder]="api.copy('askPlaceholder', 'e.g. How does sign-in work, end to end? Where is the session timeout set?')" />
          <dash-attach #att />
          <div class="ask-opts">
            <label>Workspace
              <select (change)="ws.set($any($event.target).value)">
                @for (w of data.deck()?.workspaces || []; track w.slug) { <option [value]="w.slug" [selected]="w.slug === ws()">{{ w.name }}</option> }
              </select>
            </label>
            @if (bots().length) {
              <label class="bot-pick">As
                <span class="bot-sel">
                  @if (bot(); as b) { <dash-bot-avatar [bot]="b" [size]="22" /> }
                  <select (change)="onPickBot($any($event.target).value)" aria-label="Bot">
                    <option value="" [selected]="!botId()">No bot</option>
                    @for (b of bots(); track b.id) { <option [value]="b.id" [selected]="b.id === botId()">{{ b.name }}</option> }
                  </select>
                </span>
              </label>
            }
            @if (bot(); as b) {
              <!-- A bot brings its own LLM, effort and access: change them on the bot, not per message. -->
              <span class="bot-llm" title="Set on the bot">{{ botSummary(b) }} · <a routerLink="/bots" [queryParams]="{ edit: b.id }">change</a></span>
            } @else {
              <dash-agent-fields [(agent)]="agent" [(modelId)]="model" [(effort)]="effort" />
            }
            <label class="chk"><input type="checkbox" [checked]="useRefs()" (change)="useRefs.set($any($event.target).checked)"> Point it at the matches</label>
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
            <button class="btn primary" type="submit" [disabled]="busy() || att.uploading() || !q().trim()">{{ busy() ? 'Starting…' : 'Ask' }}</button>
          </div>
          <div class="hint">Enter to ask · Shift+Enter for a new line. {{ planMode() ? 'Read-only: the agent can look things up but not change anything until you turn plan mode off.' : 'Plan mode is off: this run can make changes right away.' }}</div>
        </form>

        <div class="panel">
          <div class="panel-h"><h2>Starting points</h2><span class="ty">{{ results().length ? 'Top matches from the local search (free, no agent)' : '' }}</span></div>
          <div class="panel-b">
            @for (r of results(); track r.id) {
              <div class="sp-row">
                <span [class]="'src src-' + r.source">{{ r.sourceLabel }}</span>
                <div class="main"><div class="t" [innerHTML]="mark(r.title) | trustedHtml"></div>
                  <div class="s" [innerHTML]="mark(r.section ? '§ ' + r.section : r.snippet) | trustedHtml"></div></div>
              </div>
            } @empty { <div class="empty">{{ q().trim() ? 'No matches; the agent will search on its own.' : 'Type a question to see which docs, skills and memories match.' }}</div> }
          </div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-h"><h2>{{ bot() ? 'Your messages to ' + bot()!.name : 'Recent questions' }}</h2></div>
        <div class="panel-b">
          @for (r of recentAsks(); track r.id) { <dash-run-row [run]="r" /> } @empty { <div class="empty">{{ bot() ? 'Nothing sent to ' + bot()!.name + ' yet.' : 'No questions asked yet.' }}</div> }
        </div>
      </div>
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
  readonly useRefs = signal(true);
  readonly planMode = signal(true);
  /** Ask as this bot (?bot=<id>, the Bots page's Message): its instructions and memory go with the question. */
  readonly botId = signal('');
  readonly bots = computed<BotView[]>(() => (this.data.bots() || []).filter((b) => !b.problem));
  readonly bot = computed(() => this.bots().find((b) => b.id === this.botId()) || null);
  /** Searchable docs sources (Confluence, …): ticked ones are remembered in this browser. */
  readonly docSources = computed(() => this.data.docSites().filter((s) => s.searchable));
  readonly useDocs = signal<ReadonlySet<string>>(new Set(readDocsPref()));
  readonly search = signal<SearchResponse | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly results = computed<SearchResult[]>(() => (this.search()?.results || []).filter((r) => r.ref).slice(0, 6));
  /** With a bot picked: every run of that bot (messages and its schedules); else the questions asked here. */
  readonly recentAsks = computed(() => {
    const id = this.botId();
    return this.data.runs().filter((r) => (id ? r.botId === id : r.trigger === 'ask' || r.trigger === 'bot')).slice(0, 12);
  });
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private readonly att = viewChild<AttachComponent>('att');

  ngOnInit(): void {
    const q = this.route.snapshot.queryParamMap.get('q');
    if (q) { this.q.set(q); this.runSearch(); }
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

  botSummary(b: BotView): string { return llmSummary(b, agentLabel) + (isReadOnly(b) ? ' · read-only' : ''); }

  mark(s: string): string { return markTerms(s, this.search()?.terms); }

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
    this.planMode.set(isReadOnly(b));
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
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.runSearch(), 250);
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.submit(); }
  }

  private async runSearch(): Promise<void> {
    const q = this.q().trim();
    const seq = ++this.seq;
    this.router.navigate([], { queryParams: { q: q || null }, queryParamsHandling: 'merge', replaceUrl: true });
    if (!q) { this.search.set(null); return; }
    try {
      const d = await this.api.get<SearchResponse>('/api/search?limit=12&q=' + encodeURIComponent(q));
      if (seq === this.seq) this.search.set(d);
    } catch { /* search is best-effort */ }
  }

  async submit(): Promise<void> {
    const q = this.q().trim();
    if (!q || this.busy()) return;
    if (this.timer) { clearTimeout(this.timer); await this.runSearch(); }
    const prompt = this.useRefs() ? askPrompt(q, this.search()?.results || []) : q;
    const att = this.att();
    if (att?.uploading()) { this.error.set('Wait for the files to finish uploading.'); return; }
    // No budgetUsd: the server applies a cap only when it's turned on in Settings.
    const bot = this.bot();
    // As a bot, only the workspace goes with the message: the server takes the LLM, effort and access from the bot.
    const body: LaunchRequest = bot
      ? { prompt, workspace: this.ws(), botId: bot.id, trigger: 'bot', attachments: att?.ids() || [] }
      : { prompt, workspace: this.ws(), agent: this.agent(), model: this.model(), effort: this.effort() as LaunchRequest['effort'], planMode: this.planMode(), permissionMode: 'auto', trigger: 'ask', attachments: att?.ids() || [] };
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

/** A bot is read-only when it has plan mode on, or was saved with permissionMode 'plan'. */
function isReadOnly(b: BotView): boolean {
  return !!b.planMode || b.permissionMode === 'plan';
}
