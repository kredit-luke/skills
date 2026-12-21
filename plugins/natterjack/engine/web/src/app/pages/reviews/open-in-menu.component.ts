import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, HostListener, afterRenderEffect, computed, effect, inject, input, output, viewChild } from '@angular/core';
import type { OpenInItem } from './open-in.util';

const WIDTH = 320;
const HEIGHT = 190;

/**
 * The guided review's "open this file" popover: Open in Explore / in VS Code / on GitHub, each
 * saying which copy opens (or why it can't). Placed like the app's Advanced panel (fixed, from
 * the trigger's position), with the keyboard of a menu: focus starts on the first item,
 * ArrowUp/ArrowDown/Home/End move, Escape or Tab close and give focus back to the trigger, and
 * a click outside closes it. Unavailable items stay focusable (aria-disabled) so they can be read.
 * Triggers carry the class "oi-trigger": a click on another one is the parent's to handle (it
 * moves the menu there), not an outside click.
 */
@Component({
  selector: 'dash-open-in-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div #menu class="oi" role="menu" [attr.aria-label]="'Open ' + title()" [style.left.px]="at().left" [style.top.px]="at().top" (keydown)="onKey($event)">
      <div class="oi-h" aria-hidden="true">{{ title() }}</div>
      @for (i of items(); track i.id) {
        <a role="menuitem" class="oi-i" tabindex="-1" [class.off]="i.disabled" [attr.aria-disabled]="i.disabled ? 'true' : null"
           [attr.href]="i.disabled ? null : i.href" [attr.target]="!i.disabled && i.newTab ? '_blank' : null" [attr.rel]="i.newTab ? 'noopener' : null"
           (click)="pick($event, i)">
          <b>{{ i.label }}</b>
          @if (i.detail) { <span class="oi-d">{{ i.detail }}</span> }
        </a>
      }
    </div>
  `,
  styles: [`
    .oi { position: fixed; z-index: 60; width: ${WIDTH}px; max-width: calc(100vw - 16px); box-sizing: border-box; background: var(--surface, #fff); border: 1px solid var(--border-strong, #ccd); border-radius: var(--r-lg, 10px); box-shadow: var(--shadow-lg, 0 8px 24px rgba(0,0,0,.16)); padding: 6px; }
    .oi-h { font-family: var(--font-mono); font-size: 11px; color: var(--ink-soft); padding: 4px 8px 6px; overflow-wrap: anywhere; }
    .oi-i { display: flex; flex-direction: column; gap: 1px; padding: 7px 8px; border-radius: var(--r-sm, 6px); color: var(--ink); text-decoration: none; font-size: 13px; cursor: pointer; outline: none; }
    .oi-i:hover, .oi-i:focus { background: var(--paper); }
    .oi-i:focus-visible { box-shadow: inset 0 0 0 2px var(--brand-700); }
    .oi-i.off { cursor: default; color: var(--ink-faint); }
    .oi-d { font-size: 11.5px; color: var(--ink-soft); line-height: 1.35; }
    .oi-i.off .oi-d { color: var(--ink-faint); }
  `],
})
export class OpenInMenuComponent {
  readonly items = input.required<OpenInItem[]>();
  /** The file (and line) it's for: the menu's heading. */
  readonly title = input('');
  /** The button that opened it: the menu sits by it and focus goes back to it on close. */
  readonly trigger = input.required<HTMLElement>();
  readonly closed = output<void>();

  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');
  /** The item that had focus, kept across updates (an item turns on when the local copy is found). */
  private focusIdx = 0;

  /** Below the trigger, or above it when there's no room; kept on screen. */
  readonly at = computed(() => {
    const r = this.trigger().getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8));
    const top = r.bottom + 4 + HEIGHT > window.innerHeight ? Math.max(8, r.top - HEIGHT - 4) : r.bottom + 4;
    return { left, top };
  });

  constructor() {
    // Fixed beside a trigger that scrolled away (the page, or any scrolling panel): shut rather than float over the wrong line.
    const onScroll = (e: Event) => { if (!(e.target instanceof Node && this.menu().nativeElement.contains(e.target))) this.close(false); };
    window.addEventListener('scroll', onScroll, true);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('scroll', onScroll, true));
    effect((onCleanup) => {
      const t = this.trigger();
      this.focusIdx = 0;
      t.setAttribute('aria-expanded', 'true');
      onCleanup(() => t.removeAttribute('aria-expanded'));
    });
    // Focus the first item on open, and keep focus in the menu when its items change.
    afterRenderEffect(() => {
      this.items(); this.trigger();
      const menu = this.menu().nativeElement;
      if (!menu.contains(document.activeElement)) this.focusAt(this.focusIdx);
    });
  }

  private entries(): HTMLElement[] {
    return Array.from(this.menu().nativeElement.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  }

  private focusAt(i: number): void {
    const all = this.entries();
    if (!all.length) return;
    this.focusIdx = (i + all.length) % all.length;
    all[this.focusIdx].focus({ preventScroll: true });
  }

  close(refocus: boolean): void {
    if (refocus) this.trigger().focus({ preventScroll: true });
    this.closed.emit();
  }

  pick(e: Event, i: OpenInItem): void {
    if (i.disabled) { e.preventDefault(); return; }
    this.close(true);
  }

  onKey(e: KeyboardEvent): void {
    const cur = this.entries().indexOf(document.activeElement as HTMLElement);
    const at = cur < 0 ? this.focusIdx : cur;
    switch (e.key) {
      case 'ArrowDown': this.focusAt(at + 1); break;
      case 'ArrowUp': this.focusAt(at - 1); break;
      case 'Home': this.focusAt(0); break;
      case 'End': this.focusAt(-1); break;
      case 'Escape': case 'Tab': this.close(true); break;
      case ' ': (document.activeElement as HTMLElement | null)?.click(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  @HostListener('document:click', ['$event'])
  onDocClick(e: MouseEvent): void {
    const t = e.target as Node | null;
    if (t && (this.menu().nativeElement.contains(t) || this.trigger().contains(t) || (t instanceof Element && t.closest('.oi-trigger')))) return;
    this.close(false);
  }

  @HostListener('window:resize')
  onResize(): void { this.close(false); }
}
