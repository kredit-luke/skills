import { describe, expect, it } from 'vitest';
import { canRecord, dictationError, dictationSupport, downmix, encodeWav, recordError, withDictation } from './dictation';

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

describe('local dictation helpers', () => {
  it('canRecord needs MediaRecorder, getUserMedia and AudioContext (any browser)', () => {
    const ok = { MediaRecorder: class {}, AudioContext: class {}, navigator: { mediaDevices: { getUserMedia: () => null } } };
    expect(canRecord(ok)).toBe(true);
    expect(canRecord({ ...ok, MediaRecorder: undefined })).toBe(false);
    expect(canRecord({ ...ok, navigator: {} })).toBe(false);
    expect(canRecord(undefined)).toBe(false);
  });

  it('downmix averages the channels', () => {
    const one = new Float32Array([0.5, -0.5]);
    expect(downmix([one])).toBe(one);
    expect(Array.from(downmix([new Float32Array([1, 0]), new Float32Array([0, -1])]))).toEqual([0.5, -0.5]);
  });

  it('encodeWav writes a 16-bit mono PCM WAV, clipping out-of-range samples', () => {
    const buf = encodeWav(new Float32Array([0, 1, -1, 2]), 16000);
    const v = new DataView(buf);
    const str = (o: number, n: number) => String.fromCharCode(...new Uint8Array(buf, o, n));
    expect(buf.byteLength).toBe(44 + 8);
    expect([str(0, 4), str(8, 4), str(12, 4), str(36, 4)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(v.getUint32(4, true)).toBe(36 + 8);
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(28, true), v.getUint16(34, true)]).toEqual([1, 1, 16000, 32000, 16]);
    expect(v.getUint32(40, true)).toBe(8);
    expect([0, 1, 2, 3].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 32767, -32768, 32767]);
  });

  it('recordError says what a microphone failure means', () => {
    expect(recordError({ name: 'NotAllowedError' })).toMatch(/blocked/);
    expect(recordError({ name: 'NotFoundError' })).toBe('No microphone found.');
    expect(recordError(new Error('boom'))).toBe("Couldn't record: boom");
  });
});
