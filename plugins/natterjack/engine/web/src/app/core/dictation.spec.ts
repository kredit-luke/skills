import { describe, expect, it } from 'vitest';
import { dictationError, dictationSupport, withDictation } from './dictation';

describe('dictationSupport', () => {
  const api = { webkitSpeechRecognition: function () {} };
  const brands = (...names: string[]) => ({ navigator: { userAgentData: { brands: names.map((brand) => ({ brand })) } } });

  it('only Chrome itself gets a working mic', () => {
    expect(dictationSupport({ ...api, ...brands('Chromium', 'Google Chrome', 'Not.A/Brand') })).toBe('chrome');
  });
  it('Edge and other Chromium browsers have the API but send audio elsewhere', () => {
    expect(dictationSupport({ ...api, ...brands('Chromium', 'Microsoft Edge') })).toBe('not-chrome');
    expect(dictationSupport({ ...api, ...brands('Chromium', 'Brave') })).toBe('not-chrome');
    expect(dictationSupport({ ...api, navigator: {} })).toBe('not-chrome');
  });
  it('no speech API (Firefox) means no mic', () => {
    expect(dictationSupport({ ...brands('Google Chrome') })).toBe('none');
    expect(dictationSupport(undefined)).toBe('none');
  });
});

describe('withDictation', () => {
  it('starts an empty box with a capital', () => {
    expect(withDictation('', 'check jira for me')).toBe('Check jira for me');
  });
  it('adds one space after what was typed', () => {
    expect(withDictation('Hello', 'there')).toBe('Hello there');
    expect(withDictation('Hello ', ' there ')).toBe('Hello there');
  });
  it('one space between phrases, however Chrome spaces them', () => {
    expect(withDictation('', 'the dictation  ' + ' all the information')).toBe('The dictation all the information');
  });
  it('capitalises after a full stop', () => {
    expect(withDictation('Done.', 'next one')).toBe('Done. Next one');
  });
  it('nothing said leaves the box as it was', () => {
    expect(withDictation('Keep', '  ')).toBe('Keep');
  });
});

describe('dictationError', () => {
  it('explains a blocked mic and stays quiet on silence', () => {
    expect(dictationError('not-allowed')).toMatch(/blocked/);
    expect(dictationError('no-speech')).toBeNull();
    expect(dictationError('weird')).toMatch(/weird/);
  });
});
