import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { canRecord, dictationSupport } from '../../core/dictation';
import { DictationService } from '../../core/dictation.service';
import { ToastService } from '../../core/toast.service';

/**
 * Settings › Dictation: which engine the mic uses in this browser, and local whisper's setup
 * (install whisper.cpp, download its model).
 */
@Component({
  selector: 'dash-dictation-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Settings' styles don't reach a child component, so it loads the same sheet (as remote-link does).
  styleUrl: './settings.component.scss',
  template: `
    <div class="panel">
      <div class="panel-h"><h2>Dictation</h2><span class="ty">this browser</span></div>
      <div class="rows">
        <div class="row">
          <div class="lbl">
            <div class="t">Speech to text</div>
            <div class="h">What the mic in the message boxes uses. Saved in this browser only.</div>
          </div>
          <div class="ctl col">
            <label class="chk"><input type="radio" name="dict-engine" [checked]="dict.engine() === 'chrome'" (change)="dict.setEngine('chrome')">
              Chrome (Google): words appear as you speak. Your audio goes to Google.@if (chrome !== 'chrome') { <span class="ty"> Needs Chrome.</span> }</label>
            <label class="chk"><input type="radio" name="dict-engine" [checked]="dict.engine() === 'whisper'" (change)="dict.setEngine('whisper')" [disabled]="s()?.available === false || !recordable">
              On this computer (whisper.cpp): the text comes when you stop. Your audio never leaves this computer.</label>
            @if (s()?.available === false) { <span class="ty">Not on a hosted dashboard: it runs on the computer the dashboard runs on.</span> }
          </div>
        </div>
        @if (dict.engine() === 'whisper' && s(); as st) {
          <div class="row">
            <div class="lbl">
              <div class="t">whisper.cpp</div>
              <div class="h">The speech-to-text program, kept in your home folder (.natterjack/whisper) for every workspace.</div>
            </div>
            <div class="ctl">
              @if (st.server) {
                <span class="ok">Installed</span><span class="ty">{{ st.running ? 'running' : 'starts when you dictate' }}</span>
              } @else if (st.canInstall) {
                <button class="btn sm" type="button" (click)="install()" [disabled]="busy()">Install</button>
                <span class="ty">Opens a terminal that downloads it. Come back and click Re-check when it's done.</span>
                <button class="btn ghost sm" type="button" (click)="dict.load()">Re-check</button>
              } @else {
                <span class="ty">No prebuilt version for this OS: build whisper.cpp (github.com/ggml-org/whisper.cpp) and put whisper-server on PATH.</span>
              }
            </div>
          </div>
          <div class="row">
            <div class="lbl">
              <div class="t">Speech model</div>
              <div class="h">{{ st.modelLabel }}, picked for this computer. A one-time download.</div>
            </div>
            <div class="ctl">
              @if (st.modelReady) {
                <span class="ok">Downloaded</span>
              } @else if (downloading()) {
                <progress [value]="st.download!.received" [max]="st.download!.total"></progress>
                <span class="ty">{{ pct() }}%</span>
                <button class="btn ghost sm" type="button" (click)="dict.cancelDownload()">Cancel</button>
              } @else {
                <button class="btn sm" type="button" (click)="download()" [disabled]="busy()">Download</button>
                @if (st.download?.error; as err) { <span class="bad">{{ err }}</span> }
              }
            </div>
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    .row { grid-template-columns: 1fr 340px; }
    .col { flex-direction: column; align-items: flex-start; gap: 6px; }
    .ok { color: var(--green, #15803d); font-weight: 600; font-size: 13px; }
    .bad { color: #B91C1C; font-size: 12.5px; }
    progress { width: 160px; }
  `],
})
export class DictationSettingsComponent implements OnInit {
  readonly dict = inject(DictationService);
  private readonly toast = inject(ToastService);
  readonly chrome = dictationSupport();
  readonly recordable = canRecord();
  readonly s = this.dict.status;
  readonly busy = signal(false);
  readonly downloading = computed(() => { const d = this.s()?.download; return !!d && !d.done; });
  readonly pct = computed(() => { const d = this.s()?.download; return d && d.total ? Math.floor((d.received / d.total) * 100) : 0; });

  ngOnInit(): void { void this.dict.load(); }

  async install(): Promise<void> {
    this.busy.set(true);
    try {
      const r = await this.dict.install();
      this.toast.show(r.opened ? 'Installing in a terminal' : `Run this in a terminal: ${r.command}`);
    } catch (e) {
      this.toast.error((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }

  async download(): Promise<void> {
    this.busy.set(true);
    try { await this.dict.downloadModel(); } catch (e) { this.toast.error((e as Error).message); } finally { this.busy.set(false); }
  }
}
