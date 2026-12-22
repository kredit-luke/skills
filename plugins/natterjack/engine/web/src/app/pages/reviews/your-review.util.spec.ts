import { describe, expect, it } from 'vitest';
import type { AgentFinding } from '../../../../../shared/api';
import type { DraftComment } from './review-guide.util';
import { type FindingPick, type SubmitState, reviewPayload, sentLabel, splitAtLimit, staleCount, submitBlock, verdictsFor } from './your-review.util';

const HEAD = 'abc1234';
const draft = (over: Partial<DraftComment> = {}): DraftComment => ({ path: 'src/a.ts', line: 3, body: 'Rename this.', sha: HEAD, ...over });
const finding = (over: Partial<AgentFinding> = {}): AgentFinding => ({ id: 'f1', category: 'bug', severity: 'high', title: 'Off by one', text: 'Use <=.', file: 'src/b.ts', line: 9, onDiff: true, ...over });
const pick = (over: Partial<FindingPick> = {}): FindingPick => ({ finding: finding(), text: 'Use < here.', agentLabel: 'Codex', sha: HEAD, review: `${HEAD}|codex|t1`, ...over });
const state = (over: Partial<SubmitState> = {}): SubmitState => ({ event: 'COMMENT', text: '', comments: 1, stale: 0, hold: null, sending: false, mine: false, ...over });

describe('reviewPayload', () => {
  it('puts drafts and findings in one comments array, the findings with the "Found by" line', () => {
    const p = reviewPayload([draft()], [pick()], ' Looks close. ', 'APPROVE');
    expect(p.event).toBe('APPROVE');
    expect(p.body).toBe('Looks close.');
    expect(p.comments).toEqual([
      { path: 'src/a.ts', line: 3, body: 'Rename this.' },
      { path: 'src/b.ts', line: 9, body: '**Bug (high): Off by one**\n\nUse < here.\n\n<sub>Found by Codex in an agent review.</sub>' },
    ]);
  });

  it('sends a finding off the diff with its file (or none), for the server to put in the text', () => {
    const p = reviewPayload([], [pick({ finding: finding({ onDiff: false, file: null, line: null }) })], '', 'COMMENT');
    expect(p.comments[0]).toMatchObject({ path: '', line: 0 });
  });
});

describe('submitBlock', () => {
  it('lets a comment with something to post go', () => {
    expect(submitBlock(state())).toBeNull();
    expect(submitBlock(state({ comments: 0, text: 'Nice.' }))).toBeNull();
  });

  it('blocks a comment with nothing to post', () => {
    expect(submitBlock(state({ comments: 0, text: '  ' }))).toMatch(/nothing/i);
  });

  it('lets an approval go with no text and no comments', () => {
    expect(submitBlock(state({ event: 'APPROVE', comments: 0 }))).toBeNull();
  });

  it('blocks a request for changes with no overall text, even with line comments', () => {
    expect(submitBlock(state({ event: 'REQUEST_CHANGES', comments: 3, text: ' ' }))).toMatch(/what needs to change/i);
    expect(submitBlock(state({ event: 'REQUEST_CHANGES', text: 'Fix the loop.' }))).toBeNull();
  });

  it('blocks stale drafts or findings until they are confirmed', () => {
    expect(submitBlock(state({ stale: 2 }))).toMatch(/older commit/i);
  });

  it('blocks while held or while a review is being sent', () => {
    expect(submitBlock(state({ event: 'APPROVE', hold: "Waiting for this commit's diff to load." }))).toBe("Waiting for this commit's diff to load.");
    expect(submitBlock(state({ event: 'REQUEST_CHANGES', text: 'x', hold: 'h' }))).toBe('h');
    // A comment doesn't bind to the diff on screen: it can go while the diff loads or failed to.
    expect(submitBlock(state({ hold: 'h' }))).toBeNull();
    expect(submitBlock(state({ sending: true }))).not.toBeNull();
  });

  it('blocks an approval or a request for changes on your own PR', () => {
    expect(submitBlock(state({ mine: true, event: 'APPROVE' }))).toMatch(/own/i);
    expect(submitBlock(state({ mine: true, event: 'COMMENT' }))).toBeNull();
  });
});

describe('verdictsFor', () => {
  it('offers only a comment on your own PR', () => {
    expect(verdictsFor(true).map((v) => v.id)).toEqual(['COMMENT']);
    expect(verdictsFor(false).map((v) => v.id)).toEqual(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']);
  });
});

describe('staleCount', () => {
  it('counts drafts from another commit (or none) and findings from an older review', () => {
    const drafts = [draft(), draft({ sha: 'old0000' }), draft({ sha: undefined })];
    const picks = [pick(), pick({ sha: 'old0000' })];
    expect(staleCount(drafts, picks, HEAD)).toEqual({ drafts: 2, findings: 1 });
  });

  it('counts nothing when everything is for the head', () => {
    expect(staleCount([draft()], [pick()], HEAD)).toEqual({ drafts: 0, findings: 0 });
  });
});

describe('splitAtLimit', () => {
  it('sends everything when it fits', () => {
    const s = splitAtLimit([draft()], [pick()], 100);
    expect(s.drafts.length).toBe(1);
    expect(s.picks.length).toBe(1);
    expect(s.left).toBe(0);
  });

  it('keeps drafts first and reports what is left over', () => {
    const drafts = Array.from({ length: 98 }, (_, i) => draft({ line: i + 1 }));
    const picks = [pick({ finding: finding({ id: 'a' }) }), pick({ finding: finding({ id: 'b' }) }), pick({ finding: finding({ id: 'c' }) }), pick({ finding: finding({ id: 'd' }) })];
    const s = splitAtLimit(drafts, picks, 100);
    expect(s.drafts.length).toBe(98);
    expect(s.picks.map((p) => p.finding.id)).toEqual(['a', 'b']);
    expect(s.left).toBe(2);
  });

  it('leaves findings for the next review when drafts alone pass the limit', () => {
    const drafts = Array.from({ length: 103 }, (_, i) => draft({ line: i + 1 }));
    const s = splitAtLimit(drafts, [pick()], 100);
    expect(s.drafts.map((d) => d.line)).toEqual(drafts.slice(0, 100).map((d) => d.line));
    expect(s.picks).toEqual([]);
    expect(s.left).toBe(4);
  });
});

describe('sentLabel', () => {
  it('says what was posted, and how many went in the text', () => {
    expect(sentLabel({ url: null, state: 'APPROVED', comments: 0, movedToBody: 0 })).toBe('Approved on GitHub.');
    expect(sentLabel({ url: null, state: 'CHANGES_REQUESTED', comments: 2, movedToBody: 1 })).toBe("Requested changes on GitHub, with 2 line comments (+1 in the review's text).");
    expect(sentLabel({ url: null, state: 'COMMENTED', comments: 1, movedToBody: 0 })).toBe('Posted your review on GitHub, with 1 line comment.');
  });
});
