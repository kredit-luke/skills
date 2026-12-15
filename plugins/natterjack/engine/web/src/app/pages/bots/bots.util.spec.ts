import { describe, expect, it } from 'vitest';
import type { BotView } from '../../../../../shared/api';
import { blankBot, botDraftFrom, botDraftToInput, llmSummary, sizeLabel } from './bots.util';

const view = (o: Partial<BotView>): BotView => ({ id: 'jira-watch', name: 'Jira watch', color: '#0ea5e9', instructions: 'Check Jira.', source: 'personal', memoryBytes: 0, ...o });

describe('bots.util', () => {
  it('turns a bot into a draft and back, leaving out what takes the defaults', () => {
    const b = view({ description: 'Waiting on me', icon: 'issues', agent: 'codex', model: 'gpt-6.1', effort: 'none', workspace: 'docs', permissionMode: 'acceptEdits' });
    expect(botDraftToInput(botDraftFrom(b))).toEqual({
      id: 'jira-watch', name: 'Jira watch', color: '#0ea5e9', instructions: 'Check Jira.', description: 'Waiting on me', icon: 'issues',
      agent: 'codex', model: 'gpt-6.1', effort: 'none', workspace: 'docs', permissionMode: 'acceptEdits',
    });
    // Claude, the robot icon and an empty description are the defaults: not sent.
    expect(botDraftToInput({ ...blankBot(), name: ' Mine ', instructions: 'x', description: ' ' })).toEqual({ name: 'Mine', color: '#6366f1', instructions: 'x', agent: 'claude', permissionMode: 'auto' });
  });

  it('read-only is plan mode, not a permission mode', () => {
    const d = botDraftFrom(view({ planMode: true, permissionMode: 'acceptEdits' }));
    expect(d.access).toBe('plan');
    const out = botDraftToInput(d);
    expect(out.planMode).toBe(true);
    expect(out.permissionMode).toBeUndefined();
    // A bot saved with permissionMode 'plan' (by hand or by an older form) is read-only too.
    expect(botDraftFrom(view({ permissionMode: 'plan' })).access).toBe('plan');
  });

  it('says what a bot runs on, and how much it remembers', () => {
    const label = (id: string) => ({ claude: 'Claude Code', codex: 'Codex' })[id] || id;
    expect(llmSummary({ agent: 'claude', model: 'local/qwen3:8b' }, label)).toBe('Claude Code · qwen3:8b');
    expect(llmSummary({ model: 'sonnet', effort: 'low' }, label)).toBe('Claude Code · sonnet · low');
    expect(llmSummary({ agent: 'codex' }, label)).toBe('Codex · default model');
    expect(sizeLabel(900)).toBe('900 B');
    expect(sizeLabel(2048)).toBe('2.0 KB');
  });
});
