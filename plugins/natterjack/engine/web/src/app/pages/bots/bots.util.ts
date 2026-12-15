import type { AgentId, BotInput, BotView, Effort, PermissionMode } from '../../../../../shared/api';

/** The colors offered first on the form (any #rrggbb works). */
export const BOT_COLORS = ['#6366f1', '#0ea5e9', '#14b8a6', '#22c55e', '#eab308', '#f97316', '#ef4444', '#ec4899', '#a855f7', '#64748b'];

/** How much a bot's runs may do: read-only (plan mode), or make changes (auto / accept edits). */
export type BotAccess = 'plan' | 'auto' | 'acceptEdits';

/** The Bots page's form, edited in place. */
export interface BotDraft {
  /** One of yours being changed, or null for a new bot. */
  id: string | null;
  name: string;
  description: string;
  color: string;
  icon: string;
  agent: AgentId;
  model: string;
  effort: string;
  workspace: string;
  access: BotAccess;
  instructions: string;
}

export function blankBot(agent: AgentId = 'claude'): BotDraft {
  return { id: null, name: '', description: '', color: BOT_COLORS[0], icon: 'bot', agent, model: '', effort: '', workspace: '', access: 'auto', instructions: '' };
}

export function botDraftFrom(b: BotView): BotDraft {
  return {
    id: b.id,
    name: b.name,
    description: b.description || '',
    color: b.color,
    icon: b.icon || 'bot',
    agent: b.agent || 'claude',
    model: b.model || '',
    effort: b.effort || '',
    workspace: b.workspace || '',
    access: b.planMode || b.permissionMode === 'plan' ? 'plan' : b.permissionMode === 'acceptEdits' ? 'acceptEdits' : 'auto',
    instructions: b.instructions,
  };
}

/** The draft as POST /api/bots takes it (the server checks it). Empty fields are left out: the deck's defaults apply. */
export function botDraftToInput(d: BotDraft): BotInput {
  const out: BotInput = { name: d.name.trim(), color: d.color, instructions: d.instructions };
  if (d.id) out.id = d.id;
  if (d.description.trim()) out.description = d.description.trim();
  if (d.icon && d.icon !== 'bot') out.icon = d.icon;
  out.agent = d.agent;
  if (d.model) out.model = d.model;
  if (d.effort) out.effort = d.effort as Effort;
  if (d.workspace) out.workspace = d.workspace;
  if (d.access === 'plan') out.planMode = true;
  else out.permissionMode = d.access as PermissionMode;
  return out;
}

/** A bot is read-only when it has plan mode on, or was saved with permissionMode 'plan'. */
export function botReadOnly(b: Pick<BotView, 'planMode' | 'permissionMode'>): boolean {
  return !!b.planMode || b.permissionMode === 'plan';
}

/** "Claude Code · sonnet · low", for a bot's card. */
export function llmSummary(b: Pick<BotView, 'agent' | 'model' | 'effort'>, agentLabel: (id: AgentId) => string): string {
  return [agentLabel(b.agent || 'claude'), b.model ? b.model.replace(/^(local|team)\//, '') : 'default model', b.effort].filter(Boolean).join(' · ');
}

/** A file size in words: "1.2 KB". */
export function sizeLabel(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}
