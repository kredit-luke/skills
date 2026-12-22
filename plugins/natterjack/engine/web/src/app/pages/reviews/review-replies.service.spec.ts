import { describe, expect, it } from 'vitest';
import { ReviewRepliesService } from './review-replies.service';

describe('ReviewRepliesService', () => {
  it('keeps each thread\'s reply apart, and gives the same one back later', () => {
    const s = new ReviewRepliesService();
    s.for('a').text.set('half a reply');
    s.for('a').replying.set(true);
    expect([s.for('a').text(), s.for('a').replying()]).toEqual(['half a reply', true]);
    s.for('a').err.set('timed out');
    expect(s.for('a').err()).toBe('timed out');
    expect([s.for('b').text(), s.for('b').replying(), s.for('b').err(), s.for('b').sending()]).toEqual(['', false, null, false]);
  });
});
