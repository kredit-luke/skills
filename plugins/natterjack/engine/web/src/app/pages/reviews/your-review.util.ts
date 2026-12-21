import type { AgentFinding, ReviewEvent, ReviewSubmit, ReviewSubmitted } from '../../../../../shared/api';
import { commentBody } from './agent-review.util';
import type { DraftComment } from './review-guide.util';

/** A picked agent finding, to post with the review: its text as edited, the agent, the commit its review was of, and that review (reviewKey). */
export interface FindingPick { finding: AgentFinding; text: string; agentLabel: string; sha: string; review: string }

/** The most line comments one review sends; the rest wait for the next one. */
export const MAX_COMMENTS = 100;

/** What the review can say: on your own PR, only a comment (GitHub refuses the others). */
export function verdictsFor(mine: boolean): { id: ReviewEvent; label: string }[] {
  const all: { id: ReviewEvent; label: string }[] = [
    { id: 'COMMENT', label: 'Comment' },
    { id: 'APPROVE', label: 'Approve' },
    { id: 'REQUEST_CHANGES', label: 'Request changes' },
  ];
  return mine ? all.slice(0, 1) : all;
}

/** What goes in this review: drafts first, then findings, up to `limit`; `left` is how many wait for the next one. */
export function splitAtLimit(drafts: DraftComment[], picks: FindingPick[], limit = MAX_COMMENTS): { drafts: DraftComment[]; picks: FindingPick[]; left: number } {
  const d = drafts.slice(0, limit);
  const p = picks.slice(0, limit - d.length);
  return { drafts: d, picks: p, left: drafts.length + picks.length - d.length - p.length };
}

/**
 * The review as /api/reviews/submit takes it: every draft and finding in one `comments` array.
 * A finding not on the diff goes with its file (or none): the server moves it into the review's text.
 */
export function reviewPayload(drafts: DraftComment[], picks: FindingPick[], text: string, event: ReviewEvent): Pick<ReviewSubmit, 'event' | 'body' | 'comments'> {
  const comments = [
    ...drafts.map(({ path, line, body }) => ({ path, line, body })),
    ...picks.map(({ finding: f, text: t, agentLabel }) => ({ path: f.onDiff ? f.file! : (f.file || ''), line: f.onDiff ? f.line! : (f.line || 0), body: commentBody(f, t, agentLabel) })),
  ];
  return { event, body: text.trim(), comments };
}

/** Drafts written on another commit than `head`, and findings from an agent review of another commit: their lines may have moved. */
export function staleCount(drafts: DraftComment[], picks: FindingPick[], head: string): { drafts: number; findings: number } {
  return { drafts: drafts.filter((d) => d.sha !== head).length, findings: picks.filter((p) => p.sha !== head).length };
}

/** What the Submit button needs to know. comments: how many go in this review; stale: drafts and findings still to check. */
export interface SubmitState { event: ReviewEvent; text: string; comments: number; stale: number; hold: string | null; sending: boolean; mine: boolean }

/** Why the review can't be submitted yet, or null when it can. */
export function submitBlock(s: SubmitState): string | null {
  if (s.sending) return 'Sending your review…';
  // Approving or requesting changes binds to the commit on screen; a comment doesn't.
  if (s.hold && s.event !== 'COMMENT') return s.hold;
  if (s.mine && s.event !== 'COMMENT') return "GitHub doesn't let you approve or request changes on your own PR.";
  if (s.event === 'COMMENT' && !s.comments && !s.text.trim()) return 'Nothing to post yet.';
  if (s.event === 'REQUEST_CHANGES' && !s.text.trim()) return 'Say what needs to change.';
  if (s.stale) return 'Check the comments from an older commit first.';
  return null;
}

/** The line shown once the review is on GitHub. */
export function sentLabel(r: ReviewSubmitted): string {
  const what = r.state === 'APPROVED' ? 'Approved' : r.state === 'CHANGES_REQUESTED' ? 'Requested changes' : 'Posted your review';
  const lines = r.comments ? `, with ${r.comments} line ${r.comments === 1 ? 'comment' : 'comments'}` : '';
  const moved = r.movedToBody ? ` (+${r.movedToBody} in the review's text)` : '';
  return `${what} on GitHub${lines}${moved}.`;
}
