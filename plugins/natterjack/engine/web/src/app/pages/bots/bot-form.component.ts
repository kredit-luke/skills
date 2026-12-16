import { ChangeDetectionStrategy, Component, OnDestroy, OnInit, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AgentId, BotsResponse, BotView } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { DataService } from '../../core/data.service';
import { LaunchService } from '../../core/launch.service';
import { ToastService } from '../../core/toast.service';
import { AgentFieldsComponent } from '../../shared/agent-fields.component';
import { BotAvatarComponent } from '../../shared/bot-avatar.component';
import { BOT_ICONS, IconComponent } from '../../shared/icon.component';
import { BOT_COLORS, type BotDraft, blankBot, botDraftFrom, botDraftToInput } from './bots.util';

/** An icon picked on the form that isn't saved yet: an upload, or one Claude drew. */
interface PendingIcon { blob: Blob; url: string }

/**
 * The bot form: create one (`bot` null) or change one of yours. Used on the Bots page and in the
 * bot page's settings panel. `done` fires on Cancel and once a save has gone through.
 */
@Component({
  selector: 'dash-bot-form',
  imports: [FormsModule, AgentFieldsComponent, BotAvatarComponent, IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './bot-form.component.scss',
  template: `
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
            placeholder="What the bot is for and how it works. E.g. Find Jira issues in ENG that are waiting on my answer (I'm mentioned in the last comment, or they're assigned to me in Ticket Review), summarise each in a line with its link, and say which are oldest. Don't change anything in Jira."></textarea>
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
  `,
})
export class BotFormComponent implements OnInit, OnDestroy {
  /** The bot to change; null for a new one. Read once, when the form opens. */
  readonly bot = input<BotView | null>(null);
  readonly done = output<void>();

  private readonly data = inject(DataService);
  private readonly api = inject(ApiService);
  private readonly launch = inject(LaunchService);
  private readonly toast = inject(ToastService);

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
  /** An icon picked but not saved yet; `removeImage`: the saved one goes when the form is saved. */
  readonly pending = signal<PendingIcon | null>(null);
  private readonly removeImage = signal(false);
  /** Bumped when the draft (edited in place) changes what the preview shows. */
  private readonly version = signal(0);

  readonly workspaces = computed(() => this.data.deck()?.workspaces || [{ slug: 'main', name: 'main' }]);
  /** The bot being edited as it's saved now (for its current icon). */
  private readonly saved = computed(() => (this.data.bots() || []).find((b) => b.id === this.draft()?.id) || null);
  readonly hasImage = computed(() => !!this.pending() || (!!this.saved()?.iconUrl && !this.removeImage()));
  /** The preview's look: the draft's color and icon, with the image picked or saved. */
  readonly look = computed(() => {
    this.version();
    const d = this.draft();
    const image = this.pending()?.url || (this.removeImage() ? null : this.saved()?.iconUrl) || null;
    return { color: d?.color || '#6366f1', icon: d?.icon, iconUrl: image };
  });

  ngOnInit(): void {
    if (!this.data.deck()) this.data.loadDeck();
    const b = this.bot();
    const d = b ? botDraftFrom(b) : blankBot(this.launch.agent());
    this.agent.set(d.agent);
    this.model.set(b ? d.model : '');
    this.effort.set(b ? d.effort : '');
    this.draft.set(d);
  }

  ngOnDestroy(): void { this.setPending(null); }

  touch(): void { this.version.update((n) => n + 1); }

  cancel(): void {
    this.setPending(null);
    this.done.emit();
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
      // The form was closed while Claude drew: this icon isn't for it.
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
      this.setPending(null);
      this.done.emit();
    } catch (e) {
      this.error.set((e as Error).message);
    } finally {
      this.saving.set(false);
    }
  }
}
