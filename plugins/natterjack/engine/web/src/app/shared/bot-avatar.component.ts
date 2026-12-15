import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { IconComponent } from './icon.component';

/** What an avatar needs of a bot (a BotView, or the form's draft before it's saved). */
export interface BotLook { color: string; icon?: string; iconUrl?: string | null }

/**
 * A bot's face: its uploaded or generated icon, or its built-in one in white, on a circle of
 * its color. Images are <img>s, so nothing in an SVG can run.
 */
@Component({
  selector: 'dash-bot-avatar',
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="av" [style.background]="bot().color" [style.width.px]="size()" [style.height.px]="size()" aria-hidden="true">
      @if (bot().iconUrl) { <img [src]="bot().iconUrl" alt="" /> }
      @else { <dash-icon [name]="bot().icon || 'bot'" [style.width.px]="size() * 0.58" [style.height.px]="size() * 0.58" /> }
    </span>
  `,
  styles: [`
    :host { display: inline-flex; flex: none; }
    .av { display: inline-flex; align-items: center; justify-content: center; border-radius: 50%; color: #fff; overflow: hidden; }
    img { width: 62%; height: 62%; object-fit: contain; }
  `],
})
export class BotAvatarComponent {
  readonly bot = input.required<BotLook>();
  readonly size = input(28);
}
