import { ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, inject, input, model, output, signal, untracked, viewChild } from '@angular/core';
import type { CommandInfo } from '../../../../shared/api';
import { CommandsService } from '../core/commands.service';
import { esc } from '../core/util';
import { TrustedHtmlPipe } from '../core/trusted-html.pipe';
import { lsGet, lsSet } from '../core/util';
import { DICTATION_NOTICE_KEY, DICTATION_SILENCE_MS, PauseDetector, type Recognizer, WHISPER_MAX_MS, canRecord, rms, dictationError, dictationSupport, newRecognizer, recordError, toWav16k, withDictation } from '../core/dictation';
import { DictationService } from '../core/dictation.service';
import { IconComponent } from './icon.component';

/**
 * A text input (or textarea) with slash-command autocomplete: typing "/" lists
 * matching skills and commands; ↑↓ move, Tab/Enter pick, Esc closes. Once a
 * command is picked its argument hint stays visible underneath. Every chat box uses
 * it (Home, Ask, the launch dialog, a run's reply box); keys the list doesn't take go
 * out on `keys`, so a box keeps its own Enter-to-send and shortcuts.
 *
 * A mic button dictates into the box (core/dictation.ts), with this browser's engine (Settings ›
 * Dictation). Chrome's: words appear as you speak; a second click, 10 s of silence, typing, or the
 * box being emptied (the message was sent) stops it. Local whisper: it records until you pause
 * after speaking (PauseDetector), click again, or 5 minutes pass; then the dashboard turns it into
 * text on this computer and it's added at the end. Emptying the box drops a recording or a
 * transcription still going.
 */
@Component({
  selector: 'dash-slash-input',
  imports: [TrustedHtmlPipe, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ac-wrap" [class.has-mic]="showMic()" [class.ml]="multiline()">
      @if (multiline()) {
        <textarea #box [rows]="rows()" [value]="value()" [placeholder]="placeholder()" [readOnly]="readonly()" [disabled]="disabled()"
          [attr.autofocus]="autofocus() ? '' : null"
          autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" [attr.aria-expanded]="open()"
          (input)="onInput($event)" (keydown)="onKey($event)" (focus)="onFocus()" (blur)="onBlur()"></textarea>
      } @else {
        <input #box [value]="value()" [placeholder]="placeholder()" [disabled]="disabled()" autocomplete="off" spellcheck="false"
          role="combobox" aria-autocomplete="list" [attr.aria-expanded]="open()"
          (input)="onInput($event)" (keydown)="onKey($event)" (focus)="onFocus()" (blur)="onBlur()">
      }
      @if (showMic()) {
        <button #micBtn type="button" class="mic" [class.on]="listening()" [class.busy]="transcribing()" [class.off]="!local() && support !== 'chrome'" (mousedown)="$event.preventDefault()" (click)="toggleMic()"
          [attr.aria-pressed]="listening()" [attr.aria-label]="transcribing() ? 'Turning it into text' : listening() ? 'Stop dictating' : 'Dictate'" [disabled]="transcribing()"
          [title]="local() ? (transcribing() ? 'Turning it into text…' : listening() ? 'Done talking? It stops when you pause, or click to stop now' : 'Dictate: talk, then pause (turned into text on this computer)')
            : support !== 'chrome' ? 'Dictation needs Chrome (it sends the audio to Google)' : listening() ? 'Stop dictating' : 'Dictate (Chrome sends the audio to Google)'">
          @if (transcribing()) { <span class="spin mic-spin" aria-hidden="true"></span> } @else { <dash-icon name="mic" /> }
        </button>
      }
      @if (open()) {
        <div class="ac-list" [class.up]="above()" role="listbox" (mousedown)="$event.preventDefault()">
          @if (loadingCmds()) {
            <div class="ac-empty">Loading commands…</div>
          } @else if (!items().length) {
            <div class="ac-empty">No matching command. It'll run as a plain prompt.</div>
          } @else {
            @for (c of items(); track c.name; let i = $index) {
              <div class="ac-item" [class.active]="i === index()" role="option" [attr.aria-selected]="i === index()" (mousedown)="accept(i)">
                <div class="l1"><span class="nm" [innerHTML]="'/' + hl(c.name) | trustedHtml"></span>
                  <span class="ah">{{ c.argumentHint }}</span><span class="tag">{{ c.source }}</span></div>
                @if (c.description) { <div class="ds">{{ c.description }}</div> }
              </div>
            }
            <div class="ac-foot">↑↓ to move · Tab or Enter to pick · Esc to close</div>
          }
        </div>
      }
    </div>
    @if (notice()) {
      <div class="modal dict-modal" (mousedown)="$event.target === $event.currentTarget && closeNotice()">
        <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="dict-notice-h" (keydown.escape)="$event.stopPropagation(); closeNotice()" (keydown.tab)="trapTab($any($event))" (keydown.shift.tab)="trapTab($any($event))">
          <h3 id="dict-notice-h">Before you dictate</h3>
          <div class="dict-body">
            <p>Dictation uses Chrome's speech recognition, which <b>sends your audio to Google</b> to turn it into text. Nothing is recorded or kept by this dashboard.</p>
            <p>Keep personal information out of what you say: customer names, account or card numbers, Social Security numbers, addresses, phone numbers, health or financial details. Type those instead.</p>
          </div>
          <div class="form-foot">
            <span></span>
            <span class="dict-acts">
              <button #noticeCancel type="button" class="btn ghost" (click)="closeNotice()">Cancel</button>
              <button #noticeOk type="button" class="btn primary" (click)="acceptNotice()">I understand, start dictating</button>
            </span>
          </div>
        </div>
      </div>
    }
    @if (listening() && local()) {
      <div class="ac-hint mic-hint"><span class="rec-dot" aria-hidden="true"></span>Listening… just pause when you're done and it turns into text (or click the mic to stop now).</div>
    } @else if (listening()) {
      <div class="ac-hint mic-hint">Listening… click the mic to stop (it stops by itself after 10 s of silence).</div>
    } @else if (transcribing()) {
      <div class="ac-hint mic-hint"><span class="spin" aria-hidden="true"></span> Turning it into text…</div>
    } @else if (micError()) {
      <div class="ac-hint mic-hint bad">{{ micError() }}</div>
    }
    @if (hint(); as h) {
      <div class="ac-hint"><b>/{{ h.name }}</b> {{ h.argumentHint }}@if (h.source === 'built-in') { · built-in }</div>
    }
  `,
  styles: [`
    :host { display: block; min-width: 0; } input { width: 100%; } .ac-hint { padding: 6px 2px 0; }
    .has-mic textarea, .has-mic input { padding-right: 40px; }
    .mic { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 30px; height: 30px; padding: 6px; border: 0; border-radius: 50%;
      background: transparent; color: var(--ink-soft); cursor: pointer; display: inline-flex; }
    .ml .mic { top: auto; bottom: 8px; transform: none; }
    .mic:hover { background: var(--paper-2); color: var(--ink); }
    .mic.off { opacity: .45; }
    .mic.busy { cursor: progress; background: var(--paper-2); }
    .mic .mic-spin { width: 16px; height: 16px; vertical-align: middle; }
    .mic-hint { display: flex; align-items: center; gap: 6px; }
    .rec-dot { width: 8px; height: 8px; border-radius: 50%; background: #DC2626; flex-shrink: 0; animation: mic-pulse 1.4s ease-in-out infinite; }
    .mic.on { background: #DC2626; color: #fff; animation: mic-pulse 1.4s ease-in-out infinite; }
    .mic dash-icon { width: 18px; height: 18px; }
    .mic-hint { font-size: 12px; color: var(--ink-soft); }
    .mic-hint.bad { color: #B91C1C; }
    .dict-modal { z-index: 950; }
    .dict-body { padding: 0 1.2rem .4rem; font-size: 14px; line-height: 1.5; color: var(--ink); }
    .dict-body p { margin: 0 0 .7rem; }
    .dict-acts { display: flex; gap: .4rem; }
    .form-foot { padding: .6rem 1.2rem 1rem; }
    @keyframes mic-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(220, 38, 38, .45); } 50% { box-shadow: 0 0 0 6px rgba(220, 38, 38, 0); } }
  `],
})
export class SlashInputComponent implements OnDestroy {
  private readonly cmds = inject(CommandsService);
  readonly value = model('');
  readonly placeholder = input('');
  readonly multiline = input(false);
  readonly rows = input(4);
  readonly readonly = input(false);
  readonly disabled = input(false);
  readonly autofocus = input(false);
  /** Open the list above the box (a box at the bottom of the page). */
  readonly above = input(false);
  /** Show the mic (Chrome dictation). Off for boxes where speech makes no sense. */
  readonly dictation = input(true);
  /** Enter with the list closed (single-line mode only). */
  readonly submitted = output<void>();
  /** Keydowns the list didn't use (Enter to send, Shift+Enter, ↑ to edit...): the host's own shortcuts. */
  readonly keys = output<KeyboardEvent>();

  private readonly dict = inject(DictationService);
  readonly support = dictationSupport();
  private readonly recordable = canRecord();
  /** This browser dictates with the dashboard's local whisper (Settings › Dictation). */
  readonly local = computed(() => this.dict.engine() === 'whisper');
  readonly showMic = computed(() => this.dictation() && (this.local() ? this.recordable : this.support !== 'none') && !this.readonly() && !this.disabled());
  readonly listening = signal(false);
  /** A local recording is being turned into text. */
  readonly transcribing = signal(false);
  private recorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  /** Listens to the microphone's loudness to stop when the person pauses. */
  private meter: { ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null = null;
  /** Bumped by a cancel: a recording or transcription from before it is dropped. */
  private take = 0;
  /** A local recording is starting (loading the status, or the browser asking for the mic). */
  private starting = false;
  readonly micError = signal('');
  /** The one-time notice that the audio goes to Google (until it's accepted in this browser). */
  readonly notice = signal(false);
  private rec: Recognizer | null = null;
  /** The text before this stretch of dictation, and what's been heard for sure since. */
  private base = '';
  private heard = '';
  private silence: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // The box emptied while listening (the message went, or was cleared): cancel, so a late result can't refill it.
    effect(() => { if (this.value() === '' && (untracked(this.listening) || untracked(this.transcribing) || this.starting)) this.cancelMic(); });
    // The box went read-only or disabled (the Stop button is gone with the mic): cancel too.
    effect(() => { if (!this.showMic() && (untracked(this.listening) || untracked(this.transcribing) || this.starting)) this.cancelMic(); });
  }

  ngOnDestroy(): void { this.cancelMic(); }

  private readonly micBtn = viewChild<ElementRef<HTMLButtonElement>>('micBtn');
  private readonly noticeCancel = viewChild<ElementRef<HTMLButtonElement>>('noticeCancel');
  private readonly noticeOk = viewChild<ElementRef<HTMLButtonElement>>('noticeOk');

  /** Close the notice without dictating; focus goes back to the mic. */
  closeNotice(): void {
    this.notice.set(false);
    setTimeout(() => this.micBtn()?.nativeElement.focus());
  }

  /** Tab and Shift+Tab stay on the notice's two buttons while it's open (it's modal). */
  trapTab(e: KeyboardEvent): void {
    const first = this.noticeCancel()?.nativeElement;
    const last = this.noticeOk()?.nativeElement;
    if (!first || !last) return;
    e.preventDefault();
    (document.activeElement === first ? last : first).focus();
  }

  toggleMic(): void {
    if (this.local()) {
      if (this.listening()) this.stopRecording();
      else if (!this.transcribing() && !this.starting) void this.startRecording();
      return;
    }
    if (this.listening()) { this.stopMic(); return; }
    if (this.support !== 'chrome') { this.micError.set('Dictation needs Chrome: it sends the audio to Google. Open the dashboard in Chrome to dictate.'); return; }
    if (lsGet(DICTATION_NOTICE_KEY) !== '1') { this.notice.set(true); setTimeout(() => this.noticeOk()?.nativeElement.focus()); return; }
    this.startMic();
  }

  acceptNotice(): void {
    lsSet(DICTATION_NOTICE_KEY, '1');
    this.notice.set(false);
    this.startMic();
  }

  private startMic(): void {
    const rec = newRecognizer();
    if (!rec) return;
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    this.base = this.value();
    this.heard = '';
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) this.heard += r[0].transcript + ' ';
        else interim += r[0].transcript;
      }
      this.value.set(withDictation(this.base, this.heard + interim));
      this.armSilence();
    };
    rec.onerror = (e) => this.micError.set(dictationError(e.error) || '');
    rec.onend = () => { this.rec = null; this.listening.set(false); this.clearSilence(); };
    this.rec = rec;
    this.micError.set('');
    try { rec.start(); } catch (e) { this.rec = null; this.micError.set((e as Error).message); return; }
    this.listening.set(true);
    this.armSilence();
    this.focus();
  }

  /** The mic clicked again, or silence: stop listening and let Chrome deliver what it heard last. */
  private stopMic(): void {
    this.clearSilence();
    this.rec?.stop();
  }

  /** Local dictation: record until the mic is clicked again (or WHISPER_MAX_MS). */
  private async startRecording(): Promise<void> {
    this.micError.set('');
    // This start's generation, taken before any await: a cancel meanwhile (the box emptied, the
    // page left) bumps it, and each step after an await gives up.
    const take = ++this.take;
    this.starting = true;
    try { await this.record(take); } finally { if (take === this.take) this.starting = false; }
  }

  private async record(take: number): Promise<void> {
    const status = this.dict.status() || (await this.dict.load());
    if (take !== this.take) return;
    if (!status?.available) { this.micError.set('Local dictation needs the dashboard on this computer.'); return; }
    if (!this.dict.whisperReady()) { this.micError.set('Local dictation isn\'t set up yet: install it and download its model in Settings › Dictation.'); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { this.micError.set(recordError(e)); return; }
    // Cancelled (or the box went away) while the browser asked for the mic.
    if (take !== this.take || !this.showMic()) { stream.getTracks().forEach((t) => t.stop()); return; }
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => void this.transcribe(take, new Blob(chunks, { type: rec.mimeType }));
    this.recorder = rec;
    this.stream = stream;
    rec.start();
    this.listening.set(true);
    this.maxTimer = setTimeout(() => this.stopRecording(), WHISPER_MAX_MS);
    this.watchForPause(stream);
    this.focus();
  }

  /** Stop by itself when the person pauses after speaking (or never speaks), like a voice assistant. */
  private watchForPause(stream: MediaStream): void {
    try {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const pause = new PauseDetector();
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buf);
        const said = pause.feed(rms(buf), performance.now());
        if (said === 'done') this.stopRecording();
        else if (said === 'nothing') { this.releaseRecorder(true); this.micError.set('Nothing was heard. Click the mic and start talking.'); }
      }, 100);
      this.meter = { ctx, timer };
    } catch { /* no level meter: the mic still stops on a click or after 5 minutes */ }
  }

  /** The mic clicked again: stop recording; onstop sends it to be turned into text. */
  private stopRecording(): void {
    this.releaseRecorder(false);
  }

  /** Stop the recorder and give the mic back; `drop`: onstop does nothing. */
  private releaseRecorder(drop: boolean): void {
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.maxTimer = null;
    if (this.meter) { clearInterval(this.meter.timer); void this.meter.ctx.close().catch(() => {}); this.meter = null; }
    const rec = this.recorder;
    this.recorder = null;
    if (rec) {
      if (drop) rec.onstop = null;
      if (rec.state !== 'inactive') rec.stop();
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.listening.set(false);
  }

  private async transcribe(take: number, recording: Blob): Promise<void> {
    if (take !== this.take) return;
    this.transcribing.set(true);
    try {
      const text = await this.dict.transcribe(await toWav16k(recording));
      if (take !== this.take) return; // the box was emptied or the mic cancelled meanwhile
      if (text) this.value.set(withDictation(this.value(), text));
      else this.micError.set('Nothing was heard.');
      this.focus();
    } catch (e) {
      if (take === this.take) this.micError.set((e as Error).message);
    } finally {
      if (take === this.take) this.transcribing.set(false);
    }
  }

  /** Stop at once and drop anything still on its way (the text in the box no longer matches it). */
  private cancelMic(): void {
    this.take++;
    this.starting = false;
    this.transcribing.set(false);
    this.releaseRecorder(true);
    this.clearSilence();
    const rec = this.rec;
    this.rec = null;
    if (rec) { rec.onresult = null; rec.onerror = null; rec.onend = null; rec.abort(); }
    this.listening.set(false);
  }

  private armSilence(): void {
    this.clearSilence();
    this.silence = setTimeout(() => this.stopMic(), DICTATION_SILENCE_MS);
  }

  private clearSilence(): void {
    if (this.silence) clearTimeout(this.silence);
    this.silence = null;
  }

  private readonly box = viewChild<ElementRef<HTMLInputElement | HTMLTextAreaElement>>('box');
  readonly open = signal(false);
  readonly index = signal(0);
  readonly query = computed(() => {
    const m = /^\/(\S*)$/.exec(this.value());
    return m ? m[1].toLowerCase() : null;
  });
  readonly loadingCmds = computed(() => this.cmds.commands() === null);
  readonly items = computed<CommandInfo[]>(() => {
    const q = this.query();
    return q === null ? [] : this.cmds.match(q);
  });
  readonly hint = computed(() => {
    const m = /^\/(\S+)\s/.exec(this.value());
    return m ? this.cmds.find(m[1]) || null : null;
  });

  focus(): void {
    const el = this.box()?.nativeElement;
    if (!el) return;
    el.focus();
    const n = el.value.length;
    el.setSelectionRange(n, n);
  }

  hl(name: string): string {
    const q = this.query() || '';
    const i = q ? name.toLowerCase().indexOf(q) : -1;
    if (i < 0) return esc(name);
    return esc(name.slice(0, i)) + '<mark>' + esc(name.slice(i, i + q.length)) + '</mark>' + esc(name.slice(i + q.length));
  }

  onInput(e: Event): void {
    this.value.set((e.target as HTMLInputElement).value);
    // Typing while dictating ends the dictation: Chrome would otherwise resend a phrase that's
    // already in the box. Click the mic again to go on.
    // Local dictation adds its text at the end when it's done, so typing meanwhile is fine.
    if (this.listening() && !this.local()) this.cancelMic();
    this.refresh();
  }

  onFocus(): void {
    this.cmds.load();
    this.refresh();
  }

  onBlur(): void {
    setTimeout(() => this.open.set(false), 120);
  }

  private refresh(): void {
    if (this.readonly()) return;
    if (this.query() === null) { this.open.set(false); return; }
    this.cmds.load();
    this.index.set(0);
    this.open.set(true);
  }

  onKey(e: KeyboardEvent): void {
    const items = this.items();
    if (this.open() && items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.index.set((this.index() + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this.accept(this.index()); return; }
    }
    if (e.key === 'Escape' && this.open()) { e.stopPropagation(); this.open.set(false); return; }
    if (e.key === 'Enter' && !this.multiline()) { e.preventDefault(); this.open.set(false); this.submitted.emit(); return; }
    if (e.key === 'Enter') this.open.set(false);
    this.keys.emit(e);
  }

  accept(i: number): void {
    const c = this.items()[i];
    if (!c) return;
    this.value.set('/' + c.name + ' ');
    this.open.set(false);
    setTimeout(() => this.focus());
  }
}
