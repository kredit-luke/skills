import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import type { HunkTag } from '../../../../../shared/api';
import type { TreeRow } from './review-files.util';

/** The files a PR changes, as a tree: each with its tag, counts and a Viewed tick. Picking one shows it in the diff. */
@Component({
  selector: 'dash-review-files',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul>
      @for (r of rows(); track $index) {
        <li [style.padding-left.px]="10 + r.depth * 14">
          @if (r.file; as f) {
            <input type="checkbox" [checked]="viewed().has(r.path)" (change)="setViewed.emit({ path: r.path, on: $any($event.target).checked })" [attr.aria-label]="'Viewed: ' + r.path" title="Viewed" />
            <button type="button" class="f" [class.seen]="viewed().has(r.path)" (click)="pick.emit(r.path)" [title]="r.path">{{ r.name }}</button>
            @if (notes().get(r.path); as n) { <span class="n" [title]="n + (n === 1 ? ' comment' : ' comments')">{{ n }}</span> }
            @if (tags().get(r.path); as t) { <span class="tag" [class.review]="t === 'core'">{{ t }}</span> }
            @if (f.additions || f.deletions) { <span class="c"><span class="add">+{{ f.additions }}</span> <span class="del">−{{ f.deletions }}</span></span> }
          } @else { <span class="d" [title]="r.path">{{ r.name }}/</span> }
        </li>
      }
    </ul>
  `,
  styles: [`
    ul { list-style: none; margin: 0; padding: 6px 0; }
    li { display: flex; align-items: center; gap: 7px; padding: 2px 12px 2px 10px; font-size: 12.5px; min-width: 0; }
    li:has(.f):hover { background: var(--paper-2); }
    input { margin: 0; flex: none; }
    .f, .d { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .f { border: 0; background: none; padding: 1px 0; font: inherit; color: var(--ink); text-align: left; cursor: pointer; border-radius: 3px; }
    .f:hover { text-decoration: underline; }
    .f:focus-visible { outline: 2px solid var(--brand-700); outline-offset: 1px; }
    .f.seen { color: var(--ink-faint); }
    .d { font-family: var(--font-mono); font-size: 11.5px; color: var(--ink-faint); }
    .tag { font-size: 9px; padding: 0 5px; letter-spacing: .06em; }
    .n { font-family: var(--font-mono); font-size: 10.5px; padding: 0 6px; border-radius: 99px; background: var(--yellow-bg); color: var(--yellow); }
    .c { font-family: var(--font-mono); font-size: 11px; white-space: nowrap; }
    .add { color: var(--green); } .del { color: var(--red); }
  `],
})
export class ReviewFilesComponent {
  readonly rows = input.required<TreeRow[]>();
  /** By path: what each file is for, the open threads and drafts in it, and the ones viewed. */
  readonly tags = input<Map<string, HunkTag | null>>(new Map());
  readonly notes = input<Map<string, number>>(new Map());
  readonly viewed = input<Set<string>>(new Set());
  readonly pick = output<string>();
  readonly setViewed = output<{ path: string; on: boolean }>();
}
