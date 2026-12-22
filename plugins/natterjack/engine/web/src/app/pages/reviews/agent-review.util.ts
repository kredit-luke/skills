import type { AgentFinding, AgentFindingCategory } from '../../../../../shared/api';

/** The groups in the order the page shows them. */
export const CATEGORIES: { id: AgentFindingCategory; label: string; one: string }[] = [
  { id: 'bug', label: 'Bugs', one: 'Bug' },
  { id: 'performance', label: 'Performance', one: 'Performance' },
  { id: 'security', label: 'Security', one: 'Security' },
  { id: 'nitpick', label: 'Nitpicks', one: 'Nitpick' },
];

/** The findings by category, in page order; empty groups left out. */
export function groupFindings(findings: AgentFinding[]): { id: AgentFindingCategory; label: string; items: AgentFinding[] }[] {
  return CATEGORIES.map((c) => ({ id: c.id, label: c.label, items: findings.filter((f) => f.category === c.id) })).filter((g) => g.items.length);
}

/**
 * Picked to post at first: everything but nitpicks when the reviewer just asked the agent; nothing
 * for a saved review that loaded by itself, so a verdict never takes findings nobody chose.
 */
export function initialPicks(findings: AgentFinding[], asked: boolean): Set<string> {
  return asked ? new Set(findings.filter((f) => f.category !== 'nitpick').map((f) => f.id)) : new Set();
}

/** A finding as a PR comment: its category and title, the (maybe edited) text, and which agent found it. */
export function commentBody(f: AgentFinding, text: string, agentLabel: string): string {
  const one = CATEGORIES.find((c) => c.id === f.category)?.one || 'Note';
  const sev = f.category === 'nitpick' ? '' : ` (${f.severity})`;
  return [`**${one}${sev}: ${f.title}**`, text.trim(), `<sub>Found by ${agentLabel} in an agent review.</sub>`].filter(Boolean).join('\n\n');
}

/** "src/db.ts:42", the file alone, or '' for the whole PR. */
export function placeOf(f: AgentFinding): string {
  return f.file ? (f.line ? `${f.file}:${f.line}` : f.file) : '';
}

/** Which agent review a finding came from: its commit, agent and time (finding ids restart at f1 in every review). */
export function reviewKey(r: { sha: string; agent: string; at: string }): string { return `${r.sha}|${r.agent}|${r.at}`; }

/** Where this browser keeps a PR's agent findings that were already posted. */
export function postedKey(repo: string, n: number): string { return `natterjack.review-posted.${repo}#${n}`; }

/** How many agent reviews per PR keep their posted findings. */
const POSTED_REVIEWS = 10;

function postedMap(raw: string | null): Record<string, string[]> {
  try {
    const m = JSON.parse(raw || '{}');
    return m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  } catch { return {}; }
}

/** The ids of `review`'s findings already posted, from the stored value (postedKey). */
export function postedIn(raw: string | null, review: string): Set<string> {
  const ids = postedMap(raw)[review];
  return new Set(Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : []);
}

/** The stored value once `ids` from `review` were posted too: the newest reviews only. */
export function withPosted(raw: string | null, review: string, ids: string[]): string {
  const m = postedMap(raw);
  const all = [...postedIn(raw, review), ...ids];
  delete m[review];
  m[review] = [...new Set(all)];
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - POSTED_REVIEWS))) delete m[k];
  return JSON.stringify(m);
}
