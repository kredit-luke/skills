import { describe, expect, it } from 'vitest';
import { otherFiles, othersLabel, sameName } from './md-file-switch';

describe('sameName', () => {
  it('the file that opened first, then the others the server listed', () => {
    expect(sameName({ path: 'C:\\out\\plan.md', text: '', others: ['C:\\ws\\plan.md', '/h/plan.md'] })).toEqual(['C:\\out\\plan.md', 'C:\\ws\\plan.md', '/h/plan.md']);
  });
  it('just the file when there are no others (an absolute path, a Factory plan)', () => {
    expect(sameName({ path: '/a/plan.md', text: '' })).toEqual(['/a/plan.md']);
    expect(sameName({ path: '/a/plan.md', text: '', others: [] })).toEqual(['/a/plan.md']);
  });
});

describe('otherFiles', () => {
  const group = ['/out/plan.md', '/ws/plan.md', '/h/plan.md'];
  it('every file with the name except the one shown, in the server\'s order', () => {
    expect(otherFiles(group, '/out/plan.md')).toEqual(['/ws/plan.md', '/h/plan.md']);
    expect(otherFiles(group, '/ws/plan.md')).toEqual(['/out/plan.md', '/h/plan.md']);
  });
  it('none when only one file has the name', () => {
    expect(otherFiles(['/a/plan.md'], '/a/plan.md')).toEqual([]);
    expect(otherFiles([], '/a/plan.md')).toEqual([]);
  });
});

describe('othersLabel', () => {
  it('counts the other files', () => {
    expect(othersLabel(1)).toBe('1 other file shares this name');
    expect(othersLabel(3)).toBe('3 other files share this name');
  });
});
