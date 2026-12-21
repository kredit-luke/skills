import { describe, expect, it } from 'vitest';
import { buildThread } from '../runs/thread';
import { bytes, pastedName, vscodeUrl } from './util';

describe('bytes', () => {
  it('picks a readable unit', () => {
    expect(bytes(0)).toBe('0 B');
    expect(bytes(2048)).toBe('2 KB');
    expect(bytes(3.5 * 1024 * 1024)).toBe('3.5 MB');
  });
});

describe('pastedName', () => {
  it('names a pasted screenshot by time, with the right extension', () => {
    const at = new Date(2026, 8, 26, 14, 5, 9);
    expect(pastedName('image/png', at)).toBe('screenshot-2026-09-26-140509.png');
    expect(pastedName('image/jpeg', at)).toBe('screenshot-2026-09-26-140509.jpg');
  });
});

describe('reply attachments in the transcript', () => {
  it('keep a reply that is only files, with its attachments', () => {
    const f = { id: 'abc', name: 'x.png', file: 'abc-x.png', size: 1, kind: 'image', path: '/x.png' };
    const t = buildThread([{ type: 'human', text: '', turn: 2, uuid: 'u', attachments: [f] }]);
    expect(t.items).toHaveLength(1);
    const h = t.items[0];
    expect(h.kind).toBe('human');
    if (h.kind === 'human') expect(h.attachments).toEqual([f]);
  });
});

describe('vscodeUrl', () => {
  it('opens a path, at a line when given one', () => {
    expect(vscodeUrl('C:\\work\\api\\a.ts')).toBe('vscode://file/C:/work/api/a.ts');
    expect(vscodeUrl('/home/me/api/a.ts', 42)).toBe('vscode://file//home/me/api/a.ts:42');
    expect(vscodeUrl('C:/work/a.ts', null)).toBe('vscode://file/C:/work/a.ts');
    expect(vscodeUrl('C:/work/a.ts', 0)).toBe('vscode://file/C:/work/a.ts');
  });

  it('percent-encodes each path segment so #, ?, % and spaces survive, keeping the drive colon', () => {
    expect(vscodeUrl('C:\\src\\C#\\Program.cs', 7)).toBe('vscode://file/C:/src/C%23/Program.cs:7');
    expect(vscodeUrl('C:/work/what?/100%.md')).toBe('vscode://file/C:/work/what%3F/100%25.md');
    expect(vscodeUrl('C:/My Projects/a b.ts', 3)).toBe('vscode://file/C:/My%20Projects/a%20b.ts:3');
    expect(vscodeUrl('/home/me/C#/notes #1.md', 2)).toBe('vscode://file//home/me/C%23/notes%20%231.md:2');
  });
});
