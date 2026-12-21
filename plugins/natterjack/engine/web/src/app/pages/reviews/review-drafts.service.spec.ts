import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReviewDraftsService } from './review-drafts.service';
import { draftsKey } from './review-guide.util';

const key = draftsKey('acme/api', 7);
const a = { path: 'src/a.ts', line: 3, body: 'one', sha: 'abc1234' };
const b = { path: 'src/b.ts', line: 9, body: 'two', sha: 'abc1234' };

describe('ReviewDraftsService', () => {
  const g = globalThis as any;
  let store: Map<string, string>;
  let win: EventTarget;

  beforeEach(() => {
    store = new Map();
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    win = new EventTarget();
    g.window = win;
  });
  afterEach(() => { delete g.localStorage; delete g.window; });

  it('loads drafts saved before (same key and shape)', () => {
    store.set(key, JSON.stringify([a, b]));
    expect(new ReviewDraftsService().drafts('acme/api', 7)()).toEqual([a, b]);
  });

  it('a change starts from what is stored now, so drafts posted in another tab are not written back', () => {
    store.set(key, JSON.stringify([a, b]));
    const s = new ReviewDraftsService();
    const shown = s.drafts('acme/api', 7);
    expect(shown()).toEqual([a, b]);
    store.set(key, JSON.stringify([]));            // another tab posted both
    s.add('acme/api', 7, { path: 'src/c.ts', line: 1, body: 'three' });
    expect(JSON.parse(store.get(key)!)).toEqual([{ path: 'src/c.ts', line: 1, body: 'three' }]);
    expect(shown()).toEqual([{ path: 'src/c.ts', line: 1, body: 'three' }]);
  });

  it("follows another tab's changes through the storage event", () => {
    store.set(key, JSON.stringify([a, b]));
    const s = new ReviewDraftsService();
    const shown = s.drafts('acme/api', 7);
    const e = Object.assign(new Event('storage'), { key, newValue: JSON.stringify([b]) });
    win.dispatchEvent(e);
    expect(shown()).toEqual([b]);
  });

  it('remove drops one stored copy per draft, and keepFor rebinds the rest to the new commit', () => {
    store.set(key, JSON.stringify([a, b, a]));
    const s = new ReviewDraftsService();
    s.remove('acme/api', 7, [a]);
    expect(s.drafts('acme/api', 7)()).toEqual([b, a]);
    s.keepFor('acme/api', 7, 'def5678');
    expect(JSON.parse(store.get(key)!).map((d: any) => d.sha)).toEqual(['def5678', 'def5678']);
  });
});
