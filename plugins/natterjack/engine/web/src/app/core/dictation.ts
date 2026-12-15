/**
 * Dictation, phase 1: Chrome's Web Speech API. Chrome sends the audio to Google and gives text
 * back as you speak. Edge has the same API but sends the audio to Microsoft, so it gets a disabled
 * mic that says to use Chrome; a browser without the API gets no mic at all.
 */

/** 'chrome': the mic works. 'not-chrome': the API is there but it isn't Chrome. 'none': no mic. */
export type DictationSupport = 'chrome' | 'not-chrome' | 'none';

interface BrandsNavigator { userAgentData?: { brands?: { brand: string }[] } }

export function dictationSupport(win: unknown = typeof window === 'undefined' ? undefined : window): DictationSupport {
  const w = win as (Record<string, unknown> & { navigator?: BrandsNavigator }) | undefined;
  if (!w || !(w['SpeechRecognition'] || w['webkitSpeechRecognition'])) return 'none';
  // Only Chrome itself lists "Google Chrome" (Edge, Brave, Opera list "Chromium" and their own name).
  const brands = w.navigator?.userAgentData?.brands || [];
  return brands.some((b) => b.brand === 'Google Chrome') ? 'chrome' : 'not-chrome';
}

/**
 * The box's text with what was said added at the end: one space between, a capital after a full stop.
 * Chrome starts each phrase after the first with a space, so runs of spaces in what was said become one.
 */
export function withDictation(base: string, said: string): string {
  const t = said.replace(/\s+/g, ' ').trim();
  if (!t) return base;
  if (!base.trim()) return t.charAt(0).toUpperCase() + t.slice(1);
  const sep = /\s$/.test(base) ? '' : ' ';
  const capital = /[.!?]\s*$/.test(base);
  return base + sep + (capital ? t.charAt(0).toUpperCase() + t.slice(1) : t);
}

/** What a recognition error means to the person (null: nothing worth saying). */
export function dictationError(code: string): string | null {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed': return 'The microphone is blocked: allow it from the icon in the address bar.';
    case 'audio-capture': return 'No microphone found.';
    case 'network': return "Dictation couldn't reach Google's speech service.";
    case 'no-speech':
    case 'aborted': return null;
    default: return `Dictation stopped (${code}).`;
  }
}

/** Set once the person has read the notice that Chrome sends the audio to Google (this browser only). */
export const DICTATION_NOTICE_KEY = 'dash.dictation.noticeSeen';

/** Stop after this long with nothing heard. */
export const DICTATION_SILENCE_MS = 10_000;

/** The parts of SpeechRecognition the input uses. */
export interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export function newRecognizer(): Recognizer | null {
  const w = window as unknown as Record<string, (new () => Recognizer) | undefined>;
  const Ctor = w['SpeechRecognition'] || w['webkitSpeechRecognition'];
  return Ctor ? new Ctor() : null;
}
