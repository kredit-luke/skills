import { describe, expect, it } from 'vitest';
import { revealOnLineChange, revealOnLoad } from './reveal-line';

describe('revealOnLoad', () => {
  it('reveals a line on the first load of a file', () => {
    expect(revealOnLoad(null, 'src/app.ts', 12)).toEqual({ reveal: true, revealed: 'src/app.ts\n12' });
  });

  it("doesn't reveal again when the same file reloads at the same line (after a save or cancel)", () => {
    const first = revealOnLoad(null, 'src/app.ts', 12);
    expect(revealOnLoad(first.revealed, 'src/app.ts', 12)).toEqual({ reveal: false, revealed: 'src/app.ts\n12' });
  });

  it('reveals for another line or another file', () => {
    expect(revealOnLoad('src/app.ts\n12', 'src/app.ts', 30).reveal).toBe(true);
    expect(revealOnLoad('src/app.ts\n12', 'src/other.ts', 12).reveal).toBe(true);
  });

  it('no line: nothing to reveal, and the same file and line later reveals again', () => {
    const none = revealOnLoad('src/app.ts\n12', 'src/other.ts', null);
    expect(none).toEqual({ reveal: false, revealed: null });
    expect(revealOnLoad(none.revealed, 'src/app.ts', 12).reveal).toBe(true);
  });
});

describe('revealOnLineChange', () => {
  it('reveals in the document the view shows when it is the current one', () => {
    expect(revealOnLineChange('src/app.ts\n12', 'k1', 'k1', 'src/app.ts', 30)).toEqual({ reveal: true, revealed: 'src/app.ts\n30' });
  });

  it('a line change always reveals, even back to the last revealed line', () => {
    expect(revealOnLineChange('src/app.ts\n12', 'k1', 'k1', 'src/app.ts', 12).reveal).toBe(true);
  });

  it('doc and line change together while loading: leaves both to the load, which then reveals the new line', () => {
    const r = revealOnLineChange('a.ts\n5', 'kA', 'kB', 'b.ts', 9);
    expect(r).toEqual({ reveal: false, revealed: 'a.ts\n5' });
    expect(revealOnLoad(r.revealed, 'b.ts', 9)).toEqual({ reveal: true, revealed: 'b.ts\n9' });
  });
});
