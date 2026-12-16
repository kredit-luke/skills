import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, output, signal, viewChild } from '@angular/core';
import type { Question, QueuedMessage, RunMeta } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { ToastService } from '../../core/toast.service';
import { answerText } from '../../runs/answer';
import { AttachComponent } from '../../shared/attach.component';
import { agentLabel, isRoutedModel, modelsFor } from '../../core/agents';
import { DataService } from '../../core/data.service';
import { SlashInputComponent } from '../../shared/slash-input.component';
import { LongTextComponent } from '../../shared/long-text.component';
import { QuestionDock, type QuestionHost } from './question-dock';
import { RunQuestionsComponent } from './run-questions.component';
import { composerAction, composerHint, offlineQueueHint, planModeBlockedReason, remoteAllows, remoteBlockedReason } from '../../runs/remote';

/** Your last auto-send choice (localStorage), the default for the next queue. */
const AUTO_SEND_KEY = 'dash.queueAutoSend';

/**
 * Bottom of a run: questions Claude asked (option buttons), a free-text reply box,
 * and the plan-mode bar. Replies resume the same session as a new turn. While Claude
 * works, what you type is queued (as in the CLI): it goes out when the turn ends, and
 * can be edited or removed until then.
 */
@Component({
  selector: 'dash-run-composer',
  imports: [AttachComponent, SlashInputComponent, LongTextComponent, RunQuestionsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './run-composer.component.scss',
  template: `
    @let r = run();
    @if (r.status === 'handedOff' && r.handedOffTo === 'hosted') {
      <div class="composer ro">
        <div class="note">Moved to your hosted dashboard, so this copy is read-only. Carry on there@if (r.hostedRunUrl) {: <a [href]="r.hostedRunUrl" target="_blank" rel="noopener">open it</a>}.</div>
      </div>
    } @else if (r.status === 'handedOff') {
      <div class="composer ro">
        <div class="note">Continued in a terminal, so the dashboard is read-only for this run. What happens there shows up above.</div>
        <code class="cmd">claude --resume {{ r.sessionId }}</code>
      </div>
    } @else {
      <div class="composer">
        @if (hint(); as h) { <div class="note remote-hint">{{ h }}</div> }
        @if (asking()) {
          @if (docked()) {
            <div class="note docked-note">{{ who() }}'s questions are in the panel on the left. Drag its edge to make it wider or narrower.</div>
          } @else {
            <dash-run-questions [host]="this" />
          }
        }

        <!-- Replying, plan mode is a checkbox in the box; this bar stays for when it's on (worth seeing) and while queueing. -->
        @if (r.planMode || mode() !== 'reply') {
        <div class="plan-bar" [class.on]="r.planMode">
          @if (r.planMode) {
            <span><b>Plan mode</b> — read-only. {{ who() }} can look but not change anything.</span>
            <button class="btn sm" type="button" [disabled]="busy() || r.status === 'running' || !!planBlocked()" [title]="planBlocked() || ''" (click)="setPlan(false)">Turn off plan mode</button>
          } @else {
            <span class="muted">{{ who() }} can make changes in {{ r.workspace }}.</span>
            <button class="linkish" type="button" [disabled]="busy() || r.status === 'running' || !!planBlocked()" [title]="planBlocked() || ''" (click)="setPlan(true)">Turn on plan mode</button>
          }
        </div>
        }

        @if (queued().length) {
          <div class="queue" [class.held]="held()">
            <div class="queue-h">
              @if (r.status === 'running') {
                <span><b>Queued</b> · sent when {{ who() }} finishes this turn</span>
              } @else if (r.queueBlocked) {
                <span><b>Queued, not sent:</b> {{ r.queueBlocked }}</span>
              } @else if (r.status === 'waiting') {
                <span><b>Queued</b> · held while {{ who() }} waits for your answer</span>
              } @else {
                <span><b>Queued</b> · held because the turn was {{ r.status }}</span>
              }
              <label class="auto" title="Send the queue even if Claude ends the turn with a question. It goes first, with a note asking Claude to ask its question again afterwards, so you can walk away without Claude deciding for you.">
                <input type="checkbox" [checked]="!!r.queueAutoSend" [disabled]="busy() || !allows('queue-auto')" (change)="setAutoSend($any($event.target).checked)" /> Auto-send
              </label>
              @if (held()) {
                <button class="btn primary sm" type="button" [disabled]="busy() || !allows('queue-send')" (click)="sendQueued()" [title]="blocked() || 'Send the queued messages as your reply'">Send now</button>
              }
            </div>
            @for (q of queued(); track q.id) {
              <div class="queue-item">
                @if (editing() === q.id) {
                  <textarea rows="2" [id]="'q-edit-' + q.id" [value]="draft()" (input)="draft.set($any($event.target).value)" (keydown)="onEditKey($event, q)" [disabled]="busy()"></textarea>
                  <div class="queue-acts">
                    <button class="btn primary sm" type="button" [disabled]="busy() || !allows('queue-edit', q.id)" (click)="saveEdit(q)">Save</button>
                    <button class="linkish" type="button" (click)="editing.set(null)">Cancel</button>
                  </div>
                } @else {
                  <dash-long-text class="queue-t" [text]="q.text" />
                  <div class="queue-acts">
                    <button class="linkish" type="button" [disabled]="busy() || !allows('queue-edit', q.id)" [title]="blocked() || ''" (click)="startEdit(q)">Edit</button>
                    <button class="linkish" type="button" [disabled]="busy() || !allows('queue-remove', q.id)" [title]="blocked() || ''" (click)="removeQueued(q)">Remove</button>
                  </div>
                }
              </div>
            }
          </div>
        }

        @if (mode() === 'queue') {
          @if (r.status === 'running') {
            <div class="note working"><span class="spin"></span> {{ who() }} is working… Type ahead to queue a message for when it's done, or cancel the turn to interrupt.</div>
          }
          <form class="reply box" (submit)="$event.preventDefault(); queue()">
            <dash-slash-input [multiline]="true" [rows]="2" [above]="true" [value]="text()" (valueChange)="text.set($event)" (keys)="onKey($event)"
              [placeholder]="r.status === 'running' ? 'Queue a message for when this turn ends, or type / for skills…' : 'Queue a message for when your computer is back…'" [disabled]="busy()" />
            <div class="row"><span class="grow"></span>
              <button class="btn primary" type="submit" [disabled]="busy() || !text().trim()">{{ busy() ? 'Queueing…' : 'Queue' }}</button>
            </div>
          </form>
          @if (r.status === 'running') {
            <div class="hint">Enter to queue · ↑ in an empty box edits the last queued message. Queued messages go out together as your next reply.</div>
          } @else {
            <div class="hint">{{ offlineQueueHint(r.status) }}</div>
          }
        } @else if (mode() === 'reply') {
          <!-- One box, as on Ask and a bot's page: the text, then Attach, plan mode, the model and Send in a row. -->
          <form class="reply box" (submit)="$event.preventDefault(); send()"
            (paste)="att()?.paste($event)" (dragover)="att()?.dragOver($event)" (drop)="att()?.drop($event)">
            <dash-slash-input [multiline]="true" [rows]="2" [above]="true" [value]="text()" (valueChange)="text.set($event)" (keys)="onKey($event)"
              [placeholder]="r.status === 'waiting' ? 'Answer in your own words…' : 'Reply to continue this conversation, or type / for skills…'" [disabled]="busy()" />
            <div class="row">
              @if (!r.remote) { <dash-attach #att [compact]="true" /> }
              <label class="opt" [title]="r.planMode ? 'Read-only: untick to let ' + who() + ' make changes' : who() + ' can make changes in ' + r.workspace + '. Tick to make it read-only.'">
                <input type="checkbox" [checked]="r.planMode" [disabled]="busy() || r.status === 'running' || !!planBlocked()" (change)="setPlan($any($event.target).checked)" /> Plan mode
              </label>
              @if (!r.agent || r.agent === 'claude') {
                @if (isRouted(r.model) && nextModel() === r.model) {
                  <button class="btn sm" type="button" [disabled]="busy()" (click)="nextModel.set('opus')" title="Send your next reply to Opus, on your Claude sign-in. The conversation so far carries over.">Continue with Opus</button>
                }
                <select class="model" [value]="nextModel()" (change)="nextModel.set($any($event.target).value)" aria-label="Model for the next reply" title="Model for the next reply">
                  @for (m of models(); track m.id) { <option [value]="m.id" [selected]="m.id === nextModel()">{{ m.label }}{{ m.id === r.model ? ' (this run so far)' : '' }}</option> }
                </select>
              }
              <span class="grow"></span>
              <button class="btn primary" type="submit" [disabled]="busy() || !!att()?.uploading() || (!text().trim() && !att()?.ids()?.length)">{{ busy() ? 'Sending…' : 'Send' }}</button>
            </div>
          </form>
          <div class="hint">Enter to send · Shift+Enter for a new line.{{ r.remote ? ' Attach files on your computer; each reply resumes the session there.' : ' Paste or drop files to attach them.' }}</div>
        } @else if (r.remote) {
          <!-- A mirrored run that can't take a message now (offline and waiting, a reply on its way, Remote control off): the hint above says why. -->
          <form class="reply box" (submit)="$event.preventDefault()">
            <dash-slash-input [multiline]="true" [rows]="2" [above]="true" [value]="text()" [placeholder]="r.status === 'waiting' ? 'Answer in your own words…' : 'Reply to continue this conversation…'" [disabled]="true" />
            <div class="row"><span class="grow"></span>
              <button class="btn primary" type="submit" [disabled]="true" [title]="hint() || ''">Send</button>
            </div>
          </form>
        }
      </div>
    }
  `,
})
export class RunComposerComponent implements QuestionHost {
  private readonly api = inject(ApiService);
  private readonly toast = inject(ToastService);
  private readonly data = inject(DataService);
  readonly run = input.required<RunMeta>();
  readonly isRouted = isRoutedModel;
  /** The model the next reply goes to: the run's own unless changed (Claude runs; e.g. from a local model on to Opus). */
  readonly nextModel = signal('');
  /** Claude's models and the Models page's local and team ones, with the run's own first if it's none of them. */
  readonly models = computed(() => {
    const claude = (this.data.agents() || []).find((a) => a.id === 'claude') || null;
    const list = modelsFor(claude, this.data.deck()?.options?.models || ['opus', 'sonnet', 'haiku', 'fable']);
    const own = this.run().model || '';
    return own && !list.some((m) => m.id === own) ? [{ id: own, label: own }, ...list] : list;
  });
  /** The run's agent, for labels. */
  readonly who = computed(() => agentLabel(this.run().agent));
  readonly changed = output<RunMeta>();

  readonly text = signal('');
  readonly busy = signal(false);
  readonly picks = signal<Record<number, string[]>>({});
  /** Typed "Other" answers, and which questions have that input open. */
  readonly notes = signal<Record<number, string>>({});
  readonly open = signal<Record<number, boolean>>({});
  readonly questions = computed<Question[]>(() => this.run().question || []);
  readonly single = computed(() => this.questions().length === 1 && !this.questions()[0].multiSelect);
  readonly anyPicked = computed(() =>
    Object.values(this.picks()).some((a) => a.length) || Object.values(this.notes()).some((n) => n.trim()));
  /** The run is waiting on questions it asked. */
  readonly asking = computed(() => this.questions().length > 0 && this.run().status === 'waiting');
  /** The option buttons and Send answers are off: sending, or the run can't take an answer now. */
  readonly locked = computed(() => this.busy() || !this.mode());
  /** On the Activity page with two columns, the questions show in the left column (question-dock.ts). */
  private readonly dock = inject(QuestionDock, { optional: true });
  readonly docked = computed(() => !!this.dock?.wide() && this.asking());
  /**
   * The main action: queue while a turn runs, reply between turns. On a mirrored run (hosted
   * dashboard) it follows the computer (runs/remote.ts composerAction): offline it's queue between
   * turns, or nothing while the run waits for an answer.
   */
  readonly mode = computed(() => composerAction(this.run(), this.live()));
  /** A mirrored run's computer right now (DataService.remoteLive); null for a pod-local run. */
  private readonly live = computed(() => this.data.remoteLive(this.run()));
  /** Why a mirrored run's commands are disabled ("Your computer is offline"); null otherwise. */
  readonly blocked = computed(() => remoteBlockedReason(this.run(), this.live()));
  /** Why plan mode can't be switched on a mirrored run (offline, Remote control off, a change already on its way); null otherwise. */
  readonly planBlocked = computed(() => planModeBlockedReason(this.run(), this.live()));
  /** The visible line saying why controls are disabled on a mirrored run; null otherwise. */
  readonly hint = computed(() => composerHint(this.run(), this.live()));
  readonly offlineQueueHint = offlineQueueHint;
  readonly queued = computed<QueuedMessage[]>(() => this.run().queued || []);
  /** The queue isn't going out by itself (a question, a cancel or restart, or a limit): offer Send now. */
  readonly held = computed(() => this.run().status !== 'running' && this.queued().length > 0);
  /** The queued message being edited, and its text so far. */
  readonly editing = signal<string | null>(null);
  readonly draft = signal('');
  private readonly att = viewChild<AttachComponent>('att');

  constructor() {
    // Docked: the page's left column shows this composer's questions; it lets go when they're answered.
    effect(() => {
      const dock = this.dock;
      if (!dock) return;
      if (this.docked()) dock.host.set(this);
      else if (dock.host() === this) dock.host.set(null);
    });
    inject(DestroyRef).onDestroy(() => { if (this.dock?.host() === this) this.dock.host.set(null); });
    // New run or new question → clear old picks and typed answers.
    let lastQ = '';
    effect(() => {
      const q = this.run().id + ' ' + JSON.stringify(this.run().question || null);
      if (q !== lastQ) { lastQ = q; this.clearAnswers(); }
    });
    // Another run, or this one changed model: the next reply starts on the run's own.
    let lastModel = '';
    effect(() => {
      const k = this.run().id + ' ' + (this.run().model || '');
      if (k !== lastModel) { lastModel = k; this.nextModel.set(this.run().model || ''); }
    });
  }

  /** Whether `action` can be sent now: always on a run of the pod's own, by the offline rule on a mirrored one. */
  allows(action: string, id?: string): boolean {
    return remoteAllows(this.run(), action, this.live(), id);
  }

  picked(qi: number, label: string): boolean { return (this.picks()[qi] || []).includes(label); }

  isOpen(qi: number): boolean { return !!this.open()[qi]; }

  setNote(qi: number, value: string): void { this.notes.set({ ...this.notes(), [qi]: value }); }

  /** "Other…": a typed answer. On a single-select question it replaces the pick; on multi-select it's added to them. */
  toggleOther(qi: number, multi: boolean): void {
    if (this.isOpen(qi)) { this.closeOther(qi); return; }
    this.open.set({ ...this.open(), [qi]: true });
    if (!multi) this.picks.set({ ...this.picks(), [qi]: [] });
    setTimeout(() => (document.getElementById('q-other-' + qi) as HTMLInputElement | null)?.focus());
  }

  private closeOther(qi: number): void {
    this.open.set({ ...this.open(), [qi]: false });
    this.notes.set({ ...this.notes(), [qi]: '' });
  }

  private clearAnswers(): void {
    this.picks.set({});
    this.notes.set({});
    this.open.set({});
  }

  pick(qi: number, label: string, multi: boolean): void {
    if (this.single()) {
      this.picks.set({ 0: [label] });
      this.reply(answerText(this.questions(), { 0: [label] }));
      return;
    }
    const cur = this.picks()[qi] || [];
    const next = multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
    this.picks.set({ ...this.picks(), [qi]: next });
    if (!multi && this.isOpen(qi)) this.closeOther(qi);
  }

  sendPicks(): void {
    if (!this.anyPicked()) return;
    const extra = this.text().trim();
    const body = answerText(this.questions(), this.picks(), this.notes()) + (extra ? '\n\n' + extra : '');
    this.reply(body, !!extra);
  }

  onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (this.mode() === 'queue') this.queue(); else this.send(); }
    // As in the CLI: up in an empty box brings back the last queued message to change it.
    const last = this.queued()[this.queued().length - 1];
    if (e.key === 'ArrowUp' && !this.text() && last && this.allows('queue-edit', last.id)) { e.preventDefault(); this.startEdit(last); }
  }

  // ---- queued messages

  async queue(): Promise<void> {
    const t = this.text().trim();
    if (!t) return;
    if (await this.queuePost('queue', { text: t, autoSend: this.autoSend() })) this.text.set('');
  }

  /** A new queue takes your last auto-send choice; an existing one keeps its own. */
  private autoSend(): boolean | undefined {
    return this.queued().length ? undefined : localStorage.getItem(AUTO_SEND_KEY) === '1';
  }

  async setAutoSend(on: boolean): Promise<void> {
    localStorage.setItem(AUTO_SEND_KEY, on ? '1' : '0');
    await this.queuePost('queue-auto', { on });
  }

  startEdit(q: QueuedMessage): void {
    if (!this.allows('queue-edit', q.id)) return;
    this.editing.set(q.id);
    this.draft.set(q.text);
    setTimeout(() => (document.getElementById('q-edit-' + q.id) as HTMLTextAreaElement | null)?.focus());
  }

  onEditKey(e: KeyboardEvent, q: QueuedMessage): void {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.saveEdit(q); }
    if (e.key === 'Escape') { e.preventDefault(); this.editing.set(null); }
  }

  async saveEdit(q: QueuedMessage): Promise<void> {
    if (!this.allows('queue-edit', q.id)) return;
    if (await this.queuePost('queue-edit', { id: q.id, text: this.draft() })) this.editing.set(null);
  }

  async removeQueued(q: QueuedMessage): Promise<void> {
    if (this.editing() === q.id) this.editing.set(null);
    await this.queuePost('queue-remove', { id: q.id });
  }

  async sendQueued(): Promise<void> {
    this.editing.set(null);
    await this.queuePost('queue-send', {});
  }

  private async queuePost(action: string, body: object): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(true);
    try {
      const res = await this.api.post<{ run: RunMeta }>('/api/runs/' + this.run().id + '/' + action, body);
      this.changed.emit(res.run);
      return true;
    } catch (e) {
      this.toast.error((e as Error).message);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  /** Enter in an "Other" input sends, unless it's confirming an IME candidate. */
  onOtherEnter(e: KeyboardEvent): void {
    if (e.isComposing || e.shiftKey) return; // Shift+Enter: a new line in the answer
    e.preventDefault();
    this.sendPicks();
  }

  send(): void {
    // Picks or typed answers waiting above go with the text, never dropped.
    if (this.anyPicked()) { this.sendPicks(); return; }
    const t = this.text().trim();
    const att = this.att();
    if (att?.uploading()) { this.toast.error('Wait for the files to finish uploading.'); return; }
    if (!t && !att?.ids().length) return;
    this.reply(t, true);
  }

  private async reply(text: string, clearText = false): Promise<void> {
    // Only a reply: a mirrored run offline takes no answer (composerAction), so nothing is queued as one.
    if (this.busy() || this.mode() !== 'reply') return;
    const att = this.att();
    if (att?.uploading()) { this.toast.error('Wait for the files to finish uploading.'); return; }
    this.busy.set(true);
    try {
      const model = this.nextModel() && this.nextModel() !== (this.run().model || '') ? this.nextModel() : undefined;
      // A mirrored run takes no attachments (they'd be on the pod, not the computer): the server refuses them.
      const files = this.run().remote ? {} : { attachments: att?.ids() || [] };
      const res = await this.api.post<{ run: RunMeta }>('/api/runs/' + this.run().id + '/reply', { text, ...files, ...(model ? { model } : {}) });
      if (clearText) this.text.set('');
      att?.clear();
      this.clearAnswers();
      this.changed.emit(res.run);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  async setPlan(on: boolean): Promise<void> {
    this.busy.set(true);
    try {
      const res = await this.api.post<{ run: RunMeta }>('/api/runs/' + this.run().id + '/plan-mode', { on });
      this.changed.emit(res.run);
      if (this.run().remote) this.toast.show('Plan mode change sent to your computer');
      else this.toast.show(on ? 'Plan mode on: the next turn is read-only' : 'Plan mode off: the next turn can make changes');
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
