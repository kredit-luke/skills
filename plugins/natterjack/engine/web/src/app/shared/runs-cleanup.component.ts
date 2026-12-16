import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, inject, output, signal } from '@angular/core';
import { DataService } from '../core/data.service';
import { ToastService } from '../core/toast.service';

/** Days the dialog starts on. */
const DEFAULT_DAYS = 30;

/**
 * Delete old runs (the Advanced panel's "Delete old runs…"): every run with no activity for N days,
 * in one go. It counts first (a dry run on the server) and says what it leaves alone.
 */
@Component({
  selector: 'dash-runs-cleanup',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="modal" (mousedown)="$event.target === $event.currentTarget && closed.emit()">
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="cleanup-h">
        <h3 id="cleanup-h">Delete old runs</h3>
        <p class="desc">Deletes every run with no activity in the chosen number of days: its transcript, changes and files. Runs you flagged, runs still watching something and runs working now are kept. This can't be undone.</p>
        <div class="body">
          <label class="days">Older than
            <input type="number" min="1" max="3650" step="1" [value]="days()" (input)="setDays($any($event.target).value)" aria-label="Days" />
            days
          </label>
          <div class="count" role="status">
            @if (error()) { <span class="err">{{ error() }}</span> }
            @else if (count() === null) { Counting… }
            @else { {{ count() === 0 ? 'No runs that old.' : count() + ' run' + (count() === 1 ? '' : 's') + ' will be deleted.' }} }
          </div>
        </div>
        <div class="form-foot">
          <span></span>
          <span class="acts">
            <button type="button" class="btn sm ghost" (click)="closed.emit()">Cancel</button>
            <button type="button" class="btn sm danger" [disabled]="!count() || busy()" (click)="run()">{{ busy() ? 'Deleting…' : 'Delete ' + (count() || '') + ' run' + (count() === 1 ? '' : 's') }}</button>
          </span>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .body { padding: 0 1.2rem 1rem; display: flex; flex-direction: column; gap: 10px; }
    .days { display: flex; align-items: center; gap: 8px; font-size: 14px; }
    .days input { width: 90px; }
    .count { font-size: 13.5px; color: var(--ink); min-height: 20px; }
    .err { color: var(--red); }
    .acts { display: flex; gap: 6px; }
    .btn.danger { background: var(--risk); border-color: var(--risk); color: #fff; }
    .btn.danger:disabled { opacity: .45; }
  `],
})
export class RunsCleanupComponent implements OnInit, OnDestroy {
  readonly closed = output<void>();
  private readonly data = inject(DataService);
  private readonly toast = inject(ToastService);

  readonly days = signal(DEFAULT_DAYS);
  /** How many runs the current days would delete (null while counting). */
  readonly count = signal<number | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;

  ngOnInit(): void { void this.recount(); }
  ngOnDestroy(): void { if (this.timer) clearTimeout(this.timer); }

  setDays(v: string): void {
    const n = Math.round(Number(v));
    this.seq++; // a count still on its way is for the old days: drop it
    this.count.set(null);
    this.error.set('');
    if (this.timer) clearTimeout(this.timer);
    if (!Number.isFinite(n) || n < 1 || n > 3650) { this.error.set('Pick a number of days from 1 to 3650.'); return; }
    this.days.set(n);
    this.timer = setTimeout(() => void this.recount(), 300);
  }

  private async recount(): Promise<void> {
    const seq = ++this.seq;
    try {
      const res = await this.data.deleteRuns({ olderThanDays: this.days(), dryRun: true });
      if (seq === this.seq) this.count.set(res.count);
    } catch (e) {
      if (seq === this.seq) this.error.set((e as Error).message);
    }
  }

  async run(): Promise<void> {
    const n = this.count();
    if (!n || this.busy()) return;
    if (!confirm(`Delete ${n} run${n === 1 ? '' : 's'} with no activity in the last ${this.days()} days? This can't be undone.`)) return;
    this.busy.set(true);
    try {
      const res = await this.data.deleteRuns({ olderThanDays: this.days() });
      this.toast.show(`Deleted ${res.deleted} old run${res.deleted === 1 ? '' : 's'}.`);
      this.closed.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.busy.set(false);
    }
  }
}
