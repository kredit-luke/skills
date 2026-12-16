import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import type { Limits, OnboardingResponse, ProfileInfo, ReposResponse, Settings, SettingKey, SnapshotStatus } from '../../../../../shared/api';
import { ApiService } from '../../core/api.service';
import { AttentionService } from '../../core/attention.service';
import { DataService } from '../../core/data.service';
import { ToastService } from '../../core/toast.service';
import { bytes } from '../../core/util';
import { PageHeaderComponent } from '../../shared/page-header.component';
import { DictationSettingsComponent } from './dictation-settings.component';
import { RemoteLinkComponent } from './remote-link.component';
import { SessionFoldersComponent } from './session-folders.component';

type LimitKey = Exclude<SettingKey, 'model' | 'effort'>;

interface NumberRow { key: LimitKey; label: string; help: string; min: number; max: number; unit: string }

/**
 * Your own settings, saved in .claude/ledger/settings.json on this machine (not committed),
 * on top of the team's .claude/dashboard/deck.json. Each change saves right away.
 */
@Component({
  selector: 'dash-settings',
  imports: [PageHeaderComponent, NgTemplateOutlet, DictationSettingsComponent, RemoteLinkComponent, RouterLink, SessionFoldersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './settings.component.scss',
  template: `
    <dash-page-header eyebrow="Workspace" title="Settings"
      sub="Yours only: saved on this machine in .claude/ledger/settings.json. Anything you don't change follows the team's .claude/dashboard/deck.json." />

    @if (error()) { <div class="warn-note">{{ error() }}</div> }
    @if (profile(); as p) {
      <div class="panel">
        <div class="panel-h"><h2>Role</h2></div>
        <div class="rows">
          <div class="row">
            <div class="lbl">
              <div class="t">How you use this workspace</div>
              @if (currentRole(); as r) {
                <div class="h">
                  @if (r.description) { {{ r.description }} }
                  @if (r.outputStyle) {
                    @if (p.styleApplied) { Claude answers in the <b>{{ r.outputStyle }}</b> style. }
                    @else { This role's <b>{{ r.outputStyle }}</b> style isn't used: you set <code>outputStyle</code> yourself in <code>.claude/settings.local.json</code>. }
                  }
                  @if (p.roleLocked) { Your role is set by whoever manages your hosted dashboard. } @else { Only this machine changes. }
                </div>
              }
            </div>
            <div class="ctl">
              <!-- Assigned on the People page (DASHBOARD_ROLE): shown, not changeable. -->
              @if (p.roleLocked) { <b>{{ currentRole()?.label || p.role }}</b> }
              @else {
                <select [disabled]="profileSaving()" (change)="saveRole($any($event.target).value)">
                  <!-- Not picked yet: a placeholder, so picking the first role is a change too. -->
                  @if (p.configured && !p.roleChosen) { <option value="" disabled selected>Pick your role</option> }
                  @for (r of p.roles; track r.id) {
                    <option [value]="r.id" [selected]="(p.roleChosen || !p.configured) && r.id === p.role">{{ r.label }}</option>
                  }
                </select>
              }
            </div>
          </div>
          <div class="row">
            <div class="lbl">
              <div class="t">Access</div>
              <div class="h">
                @if (p.access === 'full') { Full stack: Implement, Publish, the Apps and Workspaces pages, and the GitHub sign-in where it's offered. }
                @else { Read-only: ask about, explain and search the code. No Implement, Publish or GitHub sign-in. }
                @if (p.accessLocked) { Set by whoever manages your hosted dashboard. }
                @else if (!p.accessOwn) { Your role's default. }
                @else if (p.accessOwn !== p.roleAccess) { Your own setting; your role's default is {{ p.roleAccess === 'full' ? 'full stack' : 'read-only' }}. }
              </div>
            </div>
            <div class="ctl">
              <!-- Assigned on the People page (DASHBOARD_ACCESS): shown, not changeable. -->
              @if (p.accessLocked) { <b>{{ p.access === 'full' ? 'Full stack' : 'Read-only' }}</b> }
              @else {
                <select [disabled]="profileSaving()" (change)="saveAccess($any($event.target).value)">
                  <option value="default" [selected]="!p.accessOwn">Follow my role ({{ p.roleAccess === 'full' ? 'full stack' : 'read-only' }})</option>
                  <option value="full" [selected]="p.accessOwn === 'full'">Full stack</option>
                  <option value="read" [selected]="p.accessOwn === 'read'">Read-only</option>
                </select>
              }
            </div>
          </div>
          @if (source(); as src) {
            <div class="row">
              <div class="lbl">
                <div class="t">Code source</div>
                <div class="h">Where read-only copies of the code are downloaded from, set for the whole team in <code>repos.json</code> (<code>snapshot</code>). Download or update them on the Repos page.</div>
              </div>
              <div class="ctl"><span class="ty">{{ src.label || src.sourceKind }} · {{ src.connection?.connected ? 'connected' + (src.connection?.viewer ? ' as ' + src.connection?.viewer : '') : 'not connected' }}</span></div>
            </div>
          }
        </div>
      </div>
    }
    @if (s(); as s) {
      <div class="panel">
        <div class="panel-h"><h2>Activity</h2></div>
        <div class="rows">
          @for (row of numberRows.slice(0, 3); track row.key) {
            <ng-container *ngTemplateOutlet="num; context: { $implicit: row }" />
          }
          <div class="row">
            <div class="lbl">
              <div class="t">Per-run cost cap</div>
              <div class="h">Stop a run when its API-equivalent cost passes its budget (Implement $40, the other skill cards $2–8, $5 otherwise). On a subscription nothing is billed and the cap only stops runs that are working fine, so it's off by default. Turn it on if you run Claude on an API key.</div>
            </div>
            <div class="ctl">
              <label class="chk"><input type="checkbox" [checked]="s.effective.limits.runBudget" [disabled]="saving()" (change)="saveLimit('runBudget', $any($event.target).checked)"> Stop runs over budget</label>
              <ng-container *ngTemplateOutlet="teamNote; context: { $implicit: 'runBudget', team: s.team.limits.runBudget ? 'on' : 'off' }" />
            </div>
          </div>
          @if (!api.hosted()) {
            <div class="row">
              <div class="lbl">
                <div class="t">Open terminal sessions here</div>
                <div class="h">Every new Claude Code session you start in this workspace or its worktrees (<code>claude</code> in a terminal, the desktop app, an IDE) shows up in Activity by itself, and keeps up with what you type there. Exit the terminal before replying from the dashboard. With Remote control on, you can follow and answer them from your hosted dashboard too. Off, open one with <b>From terminal</b> on the Activity page.</div>
              </div>
              <div class="ctl">
                <label class="chk"><input type="checkbox" [checked]="s.effective.limits.adoptSessions" [disabled]="saving()" (change)="saveLimit('adoptSessions', $any($event.target).checked)"> Show them in Activity</label>
                <ng-container *ngTemplateOutlet="teamNote; context: { $implicit: 'adoptSessions', team: s.team.limits.adoptSessions ? 'on' : 'off' }" />
              </div>
            </div>
          }
          <div class="row">
            <div class="lbl">
              <div class="t">Default model</div>
              <div class="h">What every run starts on: the run dialog, Ask, Explain, Implement, skill cards and routines. You can still pick another in the dialog for one run.</div>
            </div>
            <div class="ctl">
              <select [disabled]="saving()" (change)="saveDefault('model', $any($event.target).value)">
                @for (m of modelOptions(); track m) { <option [value]="m" [selected]="m === s.effective.defaults.model">{{ m }}</option> }
              </select>
              <ng-container *ngTemplateOutlet="teamNote; context: { $implicit: 'model', team: s.team.defaults.model }" />
            </div>
          </div>
          <div class="row">
            <div class="lbl">
              <div class="t">Default effort</div>
              <div class="h">How hard Claude thinks by default. Higher is slower and uses more of your plan.</div>
            </div>
            <div class="ctl">
              <select [disabled]="saving()" (change)="saveDefault('effort', $any($event.target).value)">
                @for (e of s.options.efforts; track e) { <option [value]="e" [selected]="e === s.effective.defaults.effort">{{ e }}</option> }
              </select>
              <ng-container *ngTemplateOutlet="teamNote; context: { $implicit: 'effort', team: s.team.defaults.effort }" />
            </div>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-h"><h2>Alerts on this device</h2></div>
        <div class="rows">
          <div class="row">
            <div class="lbl">
              <div class="t">Sound</div>
              <div class="h">A soft chime when a run starts waiting for your answer while you're not looking at the dashboard. Saved in this browser only.</div>
            </div>
            <div class="ctl">
              <label class="chk"><input type="checkbox" [checked]="attention.sound()" (change)="attention.setSound($any($event.target).checked)"> Chime when a run waits</label>
              <button class="btn ghost sm" type="button" (click)="attention.chime()">Play it</button>
              @if (!attention.sound()) { <span class="team">A test only: tick the box to hear it when a run waits.</span> }
            </div>
          </div>
          <div class="row">
            <div class="lbl">
              <div class="t">Notifications</div>
              <div class="h">A system notification at the same moment; clicking it opens the run. The installed app's icon and the tab title always show how many runs are waiting.</div>
            </div>
            <div class="ctl">
              @if (attention.permission() === 'unsupported') {
                <span class="ty">This browser doesn't support notifications.</span>
              } @else if (attention.permission() === 'denied') {
                <span class="ty">Blocked for this site: allow notifications in the browser's site settings, then reload.</span>
              } @else {
                <label class="chk"><input type="checkbox" [checked]="attention.notify()" (change)="attention.setNotify($any($event.target).checked)"> Show a notification</label>
              }
            </div>
          </div>
        </div>
      </div>

      <dash-dictation-settings />

      <div class="panel">
        <div class="panel-h"><h2>Attachments</h2><span class="ty">{{ size(s.attachments.bytes) }} in {{ s.attachments.runs }} run{{ s.attachments.runs === 1 ? '' : 's' }}</span></div>
        <div class="rows">
          <ng-container *ngTemplateOutlet="num; context: { $implicit: numberRows[3] }" />
        </div>
      </div>
    } @else if (!error()) {
      <div class="empty">Loading…</div>
    }

    @if (setup(); as o) {
      <div class="panel">
        <div class="panel-h"><h2>Get started</h2></div>
        <div class="rows">
          <div class="row">
            <div class="lbl">
              <div class="t">Setting up this dashboard</div>
              <div class="h">
                The checklist for your role, sign-ins, code and tools.
                @if (o.remaining) { {{ o.remaining }} required step{{ o.remaining === 1 ? ' is' : 's are' }} left. } @else { Everything required is done. }
                @if (o.dismissedAt) { You chose to finish it later, so it doesn't open by itself or show on Home. }
              </div>
            </div>
            <div class="ctl">
              <button class="btn sm" type="button" [disabled]="reopening()" (click)="reopenSetup()">{{ o.dismissedAt ? 'Reopen' : 'Open' }}</button>
            </div>
          </div>
        </div>
      </div>
    }

    <div class="panel">
      <div class="panel-h"><h2>Factory</h2><span class="ty">the team's</span></div>
      <div class="rows">
        <div class="row">
          <div class="lbl">
            <div class="t">Factory policy</div>
            <div class="h">How agent work moves from ticket to merged PR: stages, gates, the security stage, limits and the Approver. It's the team's, in .claude/dashboard/factory.json, not yours alone.</div>
          </div>
          <div class="ctl"><a class="btn sm" routerLink="/factory/settings">Edit the policy</a></div>
        </div>
      </div>
    </div>

    @if (!api.hosted()) { <dash-session-folders /> }
    <dash-remote-link />

    <ng-template #num let-row>
      <div class="row">
        <div class="lbl"><div class="t">{{ row.label }}</div><div class="h">{{ row.help }}</div></div>
        <div class="ctl">
          <span class="numw"><input type="number" [min]="row.min" [max]="row.max" step="1" [value]="limit(row.key)" [disabled]="saving()"
            (change)="saveNumber(row, $any($event.target))"> <span class="unit">{{ row.unit }}</span></span>
          <ng-container *ngTemplateOutlet="teamNote; context: { $implicit: row.key, team: teamLimit(row.key) + ' ' + row.unit }" />
        </div>
      </div>
    </ng-template>

    <ng-template #teamNote let-key let-team="team">
      @if (overridden(key)) {
        <span class="team">Team default: {{ team }} · <button type="button" class="linkish" [disabled]="saving()" (click)="reset(key)">Reset</button></span>
      } @else {
        <span class="team">Team default</span>
      }
    </ng-template>
  `,
})
export class SettingsComponent implements OnInit {
  readonly api = inject(ApiService);
  private readonly data = inject(DataService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);
  readonly attention = inject(AttentionService);

  readonly s = signal<Settings | null>(null);
  readonly error = signal<string | null>(null);
  readonly saving = signal(false);
  /** The allowed aliases, plus whatever is in effect if it's a full model id. */
  readonly modelOptions = computed(() => {
    const s = this.s();
    if (!s) return [];
    const m = s.effective.defaults.model;
    return s.options.models.includes(m) ? s.options.models : [m, ...s.options.models];
  });

  readonly numberRows: NumberRow[] = [
    { key: 'maxConcurrentRuns', label: 'Runs at once', min: 1, max: 10, unit: 'runs',
      help: 'How many runs can be working at the same time. Runs waiting on your answer don\'t count. Past this, a new run or a reply is refused until one finishes; routines that come due are skipped.' },
    { key: 'pauseAtSessionPct', label: 'Pause at session usage', min: 10, max: 100, unit: '%',
      help: 'New runs and replies are refused once your current 5-hour session reaches this much of your plan. Runs already working carry on.' },
    { key: 'pauseAtWeeklyPct', label: 'Pause at weekly usage', min: 10, max: 100, unit: '%',
      help: 'The same, for your weekly limit.' },
    { key: 'keepAttachmentsDays', label: 'Keep attachments for', min: 0, max: 365, unit: 'days',
      help: 'Files you attach to a run, and files it makes for you, are deleted this long after it\'s done (not running, not waiting on you). 0 keeps them forever. Checked every 6 hours, and right away when you change this.' },
  ];

  readonly profile = signal<ProfileInfo | null>(null);
  readonly profileSaving = signal(false);
  readonly source = signal<SnapshotStatus | null>(null);

  ngOnInit(): void {
    this.load();
    this.loadProfile();
    this.data.loadOnboarding();
  }

  /** Get started (pages/setup), unless onboarding.json turns it off. */
  readonly setup = computed(() => { const o = this.data.onboarding(); return o?.enabled ? o : null; });
  readonly reopening = signal(false);

  /** Undo "I'll finish later" (so it's on Home and opens by itself again), then go to it. */
  async reopenSetup(): Promise<void> {
    this.reopening.set(true);
    try {
      if (this.setup()?.dismissedAt) this.data.onboarding.set(await this.api.post<OnboardingResponse>('/api/onboarding/dismiss', { dismissed: false }));
      this.router.navigateByUrl('/setup');
    } catch (e) { this.toast.error((e as Error).message); }
    finally { this.reopening.set(false); }
  }

  async loadProfile(): Promise<void> {
    try { this.profile.set(await this.api.get<ProfileInfo>('/api/profile')); } catch { /* the rest of the page still works */ }
    try {
      const repos = await this.api.get<ReposResponse>('/api/repos');
      if (repos.snapshotSource) this.source.set(await this.api.get<SnapshotStatus>('/api/snapshot'));
    } catch { /* no repos.json source row */ }
  }

  readonly currentRole = computed(() => { const p = this.profile(); return p ? p.roles.find((r) => r.id === p.role) || null : null; });

  async saveRole(role: string): Promise<void> {
    this.profileSaving.set(true);
    try {
      await this.api.post<ProfileInfo>('/api/profile', { role });
      // The nav and every page read the profile at load.
      location.reload();
    } catch (e) {
      this.toast.error((e as Error).message);
      this.profileSaving.set(false);
      this.loadProfile();
    }
  }

  async saveAccess(access: string): Promise<void> {
    this.profileSaving.set(true);
    try {
      await this.api.post<ProfileInfo>('/api/profile', { access });
      // Pages, skills and the Machine checks follow it: load them again.
      location.reload();
    } catch (e) {
      this.toast.error((e as Error).message);
      this.profileSaving.set(false);
      this.loadProfile();
    }
  }

  async load(): Promise<void> {
    try { this.s.set(await this.api.get<Settings>('/api/settings')); this.error.set(null); }
    catch (e) { this.error.set((e as Error).message); }
  }

  limit(key: LimitKey): number { return (this.s()!.effective.limits as unknown as Record<string, number>)[key]; }
  teamLimit(key: LimitKey): number { return (this.s()!.team.limits as unknown as Record<string, number>)[key]; }
  overridden(key: SettingKey): boolean {
    const mine = this.s()?.mine;
    if (!mine) return false;
    return key === 'model' || key === 'effort' ? key in (mine.defaults || {}) : key in (mine.limits || {});
  }
  size(n: number): string { return bytes(n); }

  saveNumber(row: NumberRow, el: HTMLInputElement): void {
    const v = Number(el.value);
    if (!Number.isInteger(v) || v < row.min || v > row.max) {
      this.toast.error(`${row.label}: a whole number from ${row.min} to ${row.max}.`);
      el.value = String(this.limit(row.key));
      return;
    }
    this.saveLimit(row.key, v);
  }

  saveLimit(key: LimitKey, value: Limits[LimitKey] | null): void { this.save({ limits: { [key]: value } }); }
  saveDefault(key: 'model' | 'effort', value: string | null): void { this.save({ defaults: { [key]: value } }); }

  reset(key: SettingKey): void {
    if (key === 'model' || key === 'effort') this.saveDefault(key, null);
    else this.saveLimit(key, null);
  }

  private async save(patch: { limits?: Record<string, unknown>; defaults?: Record<string, unknown> }): Promise<void> {
    this.saving.set(true);
    try {
      this.s.set(await this.api.post<Settings>('/api/settings', patch));
      this.toast.show('Saved');
      this.data.loadDeck(); // the run dialog and Home read limits and defaults from the deck
    } catch (e) {
      this.toast.error((e as Error).message);
      this.load();
    } finally {
      this.saving.set(false);
    }
  }
}
