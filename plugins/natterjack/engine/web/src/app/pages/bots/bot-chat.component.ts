import { ChangeDetectionStrategy, Component, OnInit, computed, inject, linkedSignal, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import type { LaunchRequest, RunMeta } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { agentLabel } from '../../core/agents';
import { ToastService } from '../../core/toast.service';
import { relTime } from '../../core/util';
import { AttachComponent } from '../../shared/attach.component';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { SlashInputComponent } from '../../shared/slash-input.component';
import { IconComponent } from '../../shared/icon.component';
import { BotFormComponent } from './bot-form.component';
import { runSnippet, runStatus } from '../../shared/run-status';
import { botReadOnly, llmSummary } from './bots.util';

/** Runs listed under the message box before "See all runs". */
const RECENT = 6;

/**
 * A bot's page (/bots/:id, from the sidebar): chat first. A message box starts a run as the bot
 * straight away (no "new session" step), and its latest runs sit underneath. Managing bots
 * (create, edit, share) stays on /bots.
 */
@Component({
  selector: 'dash-bot-chat',
  imports: [RouterLink, AttachComponent, BotAvatarComponent, BotFormComponent, IconComponent, SlashInputComponent],
  host: { '(document:keydown.escape)': 'editing.set(false)' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './bot-chat.component.scss',
  template: `
    @if (bot(); as b) {
      <div class="chat">
        <div class="who">
          @if (b.source === 'personal') {
            <button type="button" class="gear" (click)="editing.set(true)" title="Bot settings" aria-label="Bot settings"><dash-icon name="settings" /></button>
          } @else {
            <span class="gear off" title="A team bot: it changes through a pull request to .claude/dashboard/bots"><dash-icon name="settings" /></span>
          }
          <dash-bot-avatar [bot]="b" [size]="52" />
          <h1>{{ b.name }}</h1>
          @if (b.description) { <p class="desc">{{ b.description }}</p> }
          <div class="meta">
            <span>{{ summary() }}</span>
            <span class="sep">·</span><span>{{ b.source === 'team' ? 'team bot' : 'yours' }}</span>
            <span class="sep">·</span><a routerLink="/loops" [queryParams]="{ bot: b.id }">Schedules</a>
          </div>
        </div>

        <!-- Keyed by the bot, so going to another bot starts a new box: its attachments don't carry over. -->
        @for (k of [b.id]; track k) {
        <form class="panel box" (submit)="$event.preventDefault(); send()"
          (paste)="att.paste($event)" (dragover)="att.dragOver($event)" (drop)="att.drop($event)">
          <dash-slash-input [multiline]="true" [rows]="3" [value]="q()" (valueChange)="q.set($event); error.set('')" (keys)="onKey($event)" [autofocus]="true"
            [placeholder]="'Message ' + b.name + '…'" />
          <dash-attach #att />
          <div class="row">
            @if (workspaces().length > 1) {
              <select class="ws" (change)="ws.set($any($event.target).value)" aria-label="Workspace">
                @for (w of workspaces(); track w.slug) { <option [value]="w.slug" [selected]="w.slug === ws()">{{ w.name }}</option> }
              </select>
            }
            <span class="grow"></span>
            <span class="form-err">{{ error() }}</span>
            <button class="btn primary" type="submit" [disabled]="busy() || att.uploading() || !q().trim()">{{ busy() ? 'Starting…' : 'Send' }}</button>
          </div>
        </form>
        }
        <div class="hint">Enter to send · Shift+Enter for a new line. Each message starts a new run as {{ b.name }}; reply on a run to continue it.</div>

        <div class="recent">
          <div class="recent-h"><h2>Recent</h2><span class="grow"></span>
            @if (runs().length) { <a routerLink="/runs" [queryParams]="{ bot: b.id, status: '' }">See all runs →</a> }
          </div>
          @for (r of recent(); track r.id) {
            <a class="run" [routerLink]="['/runs', r.id]" [queryParams]="{ bot: b.id, status: '' }">
              <span class="sdot" [class]="'sdot ' + status(r).dot" [title]="status(r).label"></span>
              <span class="main"><span class="t">{{ r.label }}</span>@if (snippet(r); as s) { <span class="s">{{ s }}</span> }</span>
              <span class="when">{{ when(r) }}</span>
            </a>
          } @empty {
            <div class="empty">No runs yet. Send a message above, or give it a schedule.</div>
          }
        </div>
      </div>
      @if (editing()) {
        <!-- Settings in a panel over this page, so you don't leave it. Closes on Cancel, Save, × or Esc. -->
        <div class="scrim"></div>
        <aside class="drawer" role="dialog" aria-modal="true" [attr.aria-label]="'Settings for ' + b.name">
          <div class="drawer-h"><h2>{{ b.name }} settings</h2><button type="button" class="x" (click)="editing.set(false)" aria-label="Close">×</button></div>
          <dash-bot-form class="narrow" [bot]="b" (done)="editing.set(false)" />
        </aside>
      }
    } @else if (data.bots() === null) {
      <div class="empty pad">Loading…</div>
    } @else {
      <div class="empty pad">No bot called “{{ id() }}” here. <a routerLink="/bots">See all bots</a>.</div>
    }
  `,
})
export class BotChatComponent implements OnInit {
  readonly data = inject(DataService);
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  /** Read live: going from one bot to another in the sidebar reuses this page. */
  readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') || '')), { initialValue: this.route.snapshot.paramMap.get('id') || '' });
  readonly bot = computed(() => (this.data.bots() || []).find((b) => b.id === this.id()) || null);
  readonly summary = computed(() => { const b = this.bot(); return b ? llmSummary(b, agentLabel) + (botReadOnly(b) ? ' · read-only' : '') : ''; });
  /** Its runs here, newest first (the dashboard's loaded runs: the latest 200). */
  readonly runs = computed(() => this.data.activityRuns().filter((r) => r.botId === this.id()).sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
  readonly recent = computed(() => this.runs().slice(0, RECENT));
  readonly workspaces = computed(() => this.data.deck()?.workspaces || []);

  /** The draft: emptied when you switch to another bot. */
  readonly q = linkedSignal<string, string>({ source: this.id, computation: () => '' });
  readonly ws = linkedSignal(() => this.bot()?.workspace || 'main');
  /** The settings panel is open (yours only: a team bot changes through a pull request). */
  readonly editing = linkedSignal<string, boolean>({ source: this.id, computation: () => false });
  readonly busy = signal(false);
  readonly error = signal('');
  private readonly att = viewChild<AttachComponent>('att');

  ngOnInit(): void {
    if (this.data.bots() === null) void this.data.loadBots();
  }

  status(r: RunMeta) { return runStatus(r); }
  when(r: RunMeta): string { return relTime(r.endedAt || r.turnStartedAt || r.startedAt); }
  snippet(r: RunMeta): string { return runSnippet(r); }

  onKey(e: KeyboardEvent): void {
    // Not while an IME is composing: its Enter picks a candidate.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void this.send(); }
  }

  async send(): Promise<void> {
    const b = this.bot();
    const prompt = this.q().trim();
    if (!b || !prompt || this.busy()) return;
    const att = this.att();
    if (att?.uploading()) { this.error.set('Wait for the files to finish uploading.'); return; }
    // As Ask does for a bot: the server takes its LLM, effort and access from the bot.
    const body: LaunchRequest = { prompt, workspace: this.ws(), botId: b.id, trigger: 'bot', attachments: att?.ids() || [] };
    this.busy.set(true);
    try {
      const res = await this.api.post<{ run: RunMeta }>('/api/runs', body);
      att?.clear();
      this.q.set('');
      this.data.upsertRun(res.run);
      this.toast.show(b.name + ': ' + res.run.label);
      void this.router.navigate(['/runs', res.run.id]);
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
