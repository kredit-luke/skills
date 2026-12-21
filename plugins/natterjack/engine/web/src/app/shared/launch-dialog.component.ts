import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import type { AgentId, BotView, LaunchRequest, Preset, RunMeta } from '../../../../shared/api';
import { agentLabel, defaultsFor } from '../core/agents';
import { ApiService } from '../core/api.service';
import { DataService } from '../core/data.service';
import { LaunchService, type LaunchOptions } from '../core/launch.service';
import { ToastService } from '../core/toast.service';
import { AgentFieldsComponent } from './agent-fields.component';
import { botReadOnly, llmSummary } from '../pages/bots/bots.util';
import { AttachComponent } from './attach.component';
import { BotAvatarComponent } from './bot-avatar.component';
import { botMode, initialBot, tagBotId } from './launch-bot.util';
import { SlashInputComponent } from './slash-input.component';

const PERM_LABELS: Record<string, string> = {
  auto: 'auto (classifier decides)', acceptEdits: 'acceptEdits', dontAsk: 'dontAsk (allowlist only)', plan: 'plan (read-only)',
};

/** The one dialog every "start a run" button goes through. */
@Component({
  selector: 'dash-launch-dialog',
  imports: [SlashInputComponent, AttachComponent, AgentFieldsComponent, BotAvatarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .bot-sel { display: flex; align-items: center; gap: 8px; }
    .bot-llm { font-size: 13px; color: var(--text-muted); text-transform: none; letter-spacing: 0; font-family: var(--font-body); }
    .bot-hint { display: block; margin-top: 4px; font-size: 12px; font-weight: 400; color: var(--text-muted); text-transform: none; letter-spacing: 0; font-family: var(--font-body); }
  `,
  template: `
    @if (req(); as r) {
      <div class="modal" (mousedown)="onBackdrop($event)">
        <form class="modal-card" (submit)="$event.preventDefault(); submit()" (keydown.escape)="close()"
          (paste)="att.paste($event)" (dragover)="att.dragOver($event)" (drop)="att.drop($event)">
          <h3>{{ r.title || preset()?.label || 'Ad-hoc run' }}</h3>
          <div class="desc">{{ preset() ? (preset()!.description || '') : 'Runs headless in the chosen workspace with the settings below. You can reply to it afterwards.' }}</div>
          <div class="form">
            @for (a of preset()?.args || []; track a.name; let first = $first) {
              <label class="full">{{ a.label || a.name }}
                <input [value]="args()[a.name] || ''" [placeholder]="a.placeholder || ''" autocomplete="off"
                  (input)="setArg(a.name, $any($event.target).value)" [attr.data-first]="first ? '1' : null">
              </label>
            }
            @for (o of preset()?.options || []; track o.name) {
              <label class="chk full opt" [title]="o.hint || ''">
                <input type="checkbox" [checked]="!!opts()[o.name]" (change)="setOpt(o.name, $any($event.target).checked)"> {{ o.label }}
                @if (o.hint) { <span class="opt-hint">{{ o.hint }}</span> }
              </label>
            }
            <label class="full">Workspace
              <select [value]="ws()" (change)="ws.set($any($event.target).value)">
                @for (w of deck()?.workspaces || []; track w.slug) {
                  <option [value]="w.slug" [selected]="w.slug === ws()">{{ w.name }}{{ w.ticketId ? ' (' + w.ticketId + ')' : '' }}</option>
                }
              </select>
            </label>
            @if (bots().length) {
              <label class="full">{{ botMode() === 'tag' ? 'Show in channel' : 'As' }}
                <span class="bot-sel">
                  @if (bot(); as b) { <dash-bot-avatar [bot]="b" [size]="22" /> }
                  <select (change)="pickBot($any($event.target).value)" aria-label="Bot">
                    <option value="" [selected]="!botId()">No bot</option>
                    @for (b of bots(); track b.id) { <option [value]="b.id" [selected]="b.id === botId()">{{ b.name }}</option> }
                  </select>
                  @if (fullBot(); as b) { <span class="bot-llm" title="Set on the bot">{{ botSummary(b) }}</span> }
                </span>
                @if (botMode() === 'tag') { <span class="bot-hint">Lists the run in the bot's channel. It keeps Implement's own model, effort and access, and the bot's instructions and memory don't apply.</span> }
              </label>
            }
            @if (!fullBot()) {
            <dash-agent-fields [(agent)]="agent" [(modelId)]="model" [(effort)]="effort" [(touched)]="touched" />
            }
            @if (agent() === 'claude' && !fullBot()) {
            <label>Permissions
              <select (change)="perm.set($any($event.target).value)" [disabled]="planMode()">
                @for (p of permModes(); track p) { <option [value]="p" [selected]="p === perm()">{{ permLabel(p) }}</option> }
              </select>
            </label>
            }
            @if (capOn() && agent() === 'claude') {
              <label title="Claude stops when the run's API-equivalent cost passes this. On a subscription nothing is billed. Turn the cap off in Settings.">Runaway cap (API $)
                <input type="number" min="0.5" max="100" step="0.5" [value]="budget()" (input)="budget.set(+$any($event.target).value)">
              </label>
            }
            @if (!fullBot()) {
            <label class="chk full" title="Claude can read and answer but not change anything. You can switch it off from the run page later.">
              <input type="checkbox" [checked]="planMode()" (change)="planMode.set($any($event.target).checked)"> Plan mode (read-only) — switch off later from the run if it needs to make changes
            </label>
            }
            @if (!hasAutoOption()) {
              <label class="chk full" title="Nobody answers its questions: it makes the call it would recommend and records it on the ticket or PR, and marks what needs a person with a hold label instead of stopping to ask.">
                <input type="checkbox" [checked]="autonomous()" (change)="autonomous.set($any($event.target).checked)"> Autonomous (no questions)
              </label>
            }
            @for (s of docSources(); track s.key) {
              <label class="chk full" [title]="'Tells Claude to search ' + s.name + ' through its connector and cite the pages it uses'">
                <input type="checkbox" [checked]="useDocs().has(s.key)" (change)="toggleDocs(s.key, $any($event.target).checked)"> Use {{ s.name }}
              </label>
            }
            <label class="full">Prompt
              <dash-slash-input #promptBox [multiline]="true" [rows]="5" [readonly]="!!preset()" [value]="promptText()" (valueChange)="prompt.set($event)" />
            </label>
            <div class="full"><dash-attach #att /></div>
            <div class="warn-note full">Runs headless. Anything that would need your approval is denied, but Claude can ask you questions and you can reply from the run page. Draws on your subscription usage.</div>
          </div>
          <div class="form-foot">
            <span class="form-err">{{ error() }}</span>
            <span style="display:flex;gap:0.4rem">
              <button class="btn ghost" type="button" (click)="close()">Cancel</button>
              <button class="btn primary" type="submit" [disabled]="busy() || att.uploading()">Launch</button>
            </span>
          </div>
        </form>
      </div>
    }
  `,
})
export class LaunchDialogComponent {
  private readonly launch = inject(LaunchService);
  private readonly data = inject(DataService);
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  readonly req = this.launch.request;
  readonly deck = this.data.deck;
  readonly preset = computed<Preset | null>(() => {
    const r = this.req();
    return (r && r.presetId && this.deck()?.presets.find((p) => p.id === r.presetId)) || null;
  });
  readonly permModes = computed(() => this.deck()?.options.permissionModes || ['auto', 'acceptEdits', 'dontAsk', 'plan']);
  /** The per-run cap only exists when it's turned on in Settings. */
  readonly capOn = computed(() => !!this.deck()?.limits?.runBudget);
  private readonly att = viewChild<AttachComponent>('att');

  readonly args = signal<Record<string, string>>({});
  readonly opts = signal<Record<string, boolean>>({});
  readonly ws = signal('main');
  readonly agent = signal<AgentId>('claude');
  readonly model = signal('');
  readonly effort = signal('');
  readonly perm = signal('auto');
  readonly budget = signal(5);
  readonly planMode = signal(false);
  /** Nobody answers its questions (RunMeta.autonomous). A preset with an `auto` option sets it with that instead. */
  readonly autonomous = signal(false);
  readonly hasAutoOption = computed(() => (this.preset()?.options || []).some((o) => o.name === 'auto'));
  /** Searchable docs sources (Confluence, …) a run can be told to use. */
  readonly docSources = computed(() => this.data.docSites().filter((s) => s.searchable));
  readonly useDocs = signal<ReadonlySet<string>>(new Set());
  readonly prompt = signal('');
  /** Run it as this bot: its instructions, memory, LLM, effort and access (the server fills them in). */
  readonly botId = signal('');
  /** You picked the bot yourself: the deck or bot list loading or refreshing no longer changes it. */
  private readonly botPicked = signal(false);
  readonly bots = computed<BotView[]>(() => (this.data.bots() || []).filter((b) => !b.problem));
  readonly bot = computed(() => this.bots().find((b) => b.id === this.botId()) || null);
  /** 'tag' for the implement preset: the bot only lists the run in its channel (the server enforces it). */
  readonly botMode = computed(() => botMode(this.req()?.presetId, this.deck()));
  /** The bot the run is, when it is one (not just tagged): its settings replace the dialog's. */
  readonly fullBot = computed(() => (this.botMode() === 'full' ? this.bot() : null));
  readonly touched = signal(false);
  readonly error = signal('');
  readonly busy = signal(false);
  private readonly promptBox = viewChild<SlashInputComponent>('promptBox');

  /** Preset prompt with its {args} filled in as you type them. */
  readonly promptText = computed(() => {
    const p = this.preset();
    if (!p) return this.prompt();
    let text = p.prompt;
    for (const a of p.args || []) text = text.split('{' + a.name + '}').join(this.args()[a.name] || '{' + a.name + '}');
    for (const o of p.options || []) if (this.opts()[o.name] && o.append) text += o.append;
    return text;
  });

  constructor() {
    // Re-initialise the fields each time the dialog opens.
    // Only when the dialog opens: a deck refresh must not reset what you've typed.
    effect(() => {
      const r = this.req();
      if (r) untracked(() => this.init(r));
    });
    // Implement's starting bot needs the deck and the bot list: follow them as they load, until you pick one.
    effect(() => {
      const r = this.req();
      const deck = this.deck();
      const bots = this.data.bots();
      if (r && !untracked(this.botPicked)) untracked(() => this.botId.set(initialBot(r.presetId, deck, bots)));
    });
  }

  private init(r: LaunchOptions): void {
    {
      const p = r.presetId ? this.data.deck()?.presets.find((x) => x.id === r.presetId) : null;
      this.args.set({ ...(r.prefill || {}) });
      this.opts.set(Object.fromEntries((p?.options || []).map((o) => [o.name, r.options?.[o.name] ?? !!o.default])));
      this.ws.set(r.workspace || (p && p.workspace) || 'main');
      // The agent picked last (or the caller's / preset's), and its default model/effort unless one is set; a change here is for this run only.
      const agent = (r.agent || (p as any)?.agent || this.launch.agent()) as AgentId;
      this.agent.set(agent);
      const d = defaultsFor((this.data.agents() || []).find((a) => a.id === agent) || null, { model: this.launch.model(), effort: this.launch.effort() });
      this.model.set(r.model || (p && p.model) || d.model);
      this.effort.set(r.effort || (p && p.effort) || d.effort);
      this.perm.set((p && p.permissionMode) || 'auto');
      this.budget.set((p && p.budgetUsd) || 5);
      this.planMode.set(!!r.planMode);
      this.autonomous.set(false);
      this.useDocs.set(new Set(r.docSources || []));
      if (!this.data.docSites().length) this.data.loadDocs();
      this.prompt.set(r.prompt || '');
      // Implement starts on your last Implement's bot (or the Factory's intake bot); everything else on none.
      this.botPicked.set(false);
      this.botId.set(initialBot(r.presetId, this.data.deck(), this.data.bots()));
      if (this.data.bots() === null) this.data.loadBots();
      this.touched.set(false);
      this.error.set('');
      this.busy.set(false);
      this.att()?.clear();
      setTimeout(() => {
        const first = document.querySelector<HTMLInputElement>('dash-launch-dialog [data-first]');
        if (r.focusPrompt || (!p && !first)) this.promptBox()?.focus();
        else if (r.prefill) document.querySelector<HTMLButtonElement>('dash-launch-dialog button[type=submit]')?.focus();
        else first?.focus();
      }, 30);
    }
  }

  botSummary(b: BotView): string { return llmSummary(b, agentLabel) + (botReadOnly(b) ? ' · read-only' : ''); }
  /** A bot's workspace, when it has one, replaces the picked one (still changeable). A tag doesn't carry it. */
  pickBot(id: string): void {
    this.botPicked.set(true);
    this.botId.set(id);
    const w = this.fullBot()?.workspace;
    if (w) this.ws.set(w);
  }
  permLabel(p: string): string { return PERM_LABELS[p] || p; }
  setArg(name: string, v: string): void { this.args.set({ ...this.args(), [name]: v }); }
  setOpt(name: string, on: boolean): void { this.opts.set({ ...this.opts(), [name]: on }); }
  toggleDocs(key: string, on: boolean): void { const s = new Set(this.useDocs()); if (on) s.add(key); else s.delete(key); this.useDocs.set(s); }
/** Close on a press on the backdrop itself. Returns nothing: a `false` from a template handler would preventDefault every press inside the dialog. */
  onBackdrop(e: MouseEvent): void { if (e.target === e.currentTarget) this.close(); }
  close(): void { this.launch.close(); }

  async submit(): Promise<void> {
    const r = this.req();
    if (!r) return;
    const p = this.preset();
    const body: LaunchRequest = {
      workspace: this.ws(),
      agent: this.agent(),
      model: this.model(),
      effort: this.effort() as LaunchRequest['effort'],
      permissionMode: this.perm() as LaunchRequest['permissionMode'],
      planMode: this.planMode(),
      trigger: r.trigger,
      attachments: this.att()?.ids() || [],
    };
    // As a bot: the server takes the LLM, effort and access from it. Only tagged (implement): the dialog's settings stay,
    // and the server remembers the pick ('' = no bot) only when the bot field was there to pick from.
    const bot = this.fullBot();
    const tagged = this.botMode() === 'tag' ? tagBotId(this.bot()?.id || '', this.bots().length > 0) : bot?.id;
    if (tagged !== undefined) body.botId = tagged;
    if (bot) for (const k of ['agent', 'model', 'effort', 'permissionMode', 'planMode'] as const) delete body[k];
    if (this.autonomous() && !this.hasAutoOption()) body.autonomous = true;
    const docs = [...this.useDocs()].filter((k) => this.docSources().some((s) => s.key === k));
    if (docs.length) { body.docSources = docs; if (r.docPage && docs.length === 1) body.docPage = r.docPage; }
    if (this.capOn() && this.agent() === 'claude' && !bot) body.budgetUsd = Number(this.budget()) || 5;
    if (this.att()?.uploading()) { this.error.set('Wait for the files to finish uploading.'); return; }
    if (p) {
      body.presetId = p.id;
      body.args = Object.fromEntries(Object.entries(this.args()).map(([k, v]) => [k, v.trim()]));
      body.options = { ...this.opts() };
    } else {
      body.prompt = this.prompt();
      if (!body.prompt.trim()) { this.error.set('Prompt is empty.'); return; }
    }
    // The server remembers an Implement's bot (or none): reload the deck so the next open starts on it.
    const remembers = this.botMode() === 'tag';
    this.busy.set(true);
    try {
      const res = await this.api.post<{ run: RunMeta }>('/api/runs', body);
      this.close();
      this.toast.show('Started: ' + res.run.label);
      this.data.upsertRun(res.run);
      this.data.loadRuns();
      if (remembers) this.data.loadDeck();
      this.router.navigate(['/runs', res.run.id]);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
