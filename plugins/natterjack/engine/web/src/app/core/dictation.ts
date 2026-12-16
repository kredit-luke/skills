/**
 * Dictation. Two engines, picked per browser in Settings › Dictation:
 * - 'chrome': Chrome's Web Speech API. Chrome sends the audio to Google and gives text back as you
 *   speak. Edge has the same API but sends the audio to Microsoft, so it gets a disabled mic that
 *   says to use Chrome; a browser without the API gets no mic at all.
 * - 'whisper': local whisper.cpp (server/src/whisper.ts). The page records (MediaRecorder),
 *   converts it to 16 kHz mono WAV and sends it to this dashboard, which turns it into text on
 *   this computer. Any browser with a microphone; the text comes when you stop.
 */

export type DictationEngine = 'chrome' | 'whisper';
/** This browser's engine (Settings › Dictation). */
export const DICTATION_ENGINE_KEY = 'dash.dictation.engine';
/** The longest local recording: about the most /api/transcribe takes. */
export const WHISPER_MAX_MS = 5 * 60_000;
/** The sample rate whisper wants. */
export const WHISPER_RATE = 16_000;

/** Can this browser record for local dictation? */
export function canRecord(win: unknown = typeof window === 'undefined' ? undefined : window): boolean {
  const w = win as { MediaRecorder?: unknown; navigator?: { mediaDevices?: { getUserMedia?: unknown } }; AudioContext?: unknown } | undefined;
  return !!(w && w.MediaRecorder && w.navigator?.mediaDevices?.getUserMedia && w.AudioContext);
}

/** One channel from many: the average of them. */
export function downmix(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  return out;
}

/** Samples (-1..1) as a 16-bit PCM mono WAV file. */
export function encodeWav(samples: Float32Array, rate: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return buf;
}

/** A recording (whatever MediaRecorder made: webm, ogg, mp4) as 16 kHz mono WAV, converted in the browser. */
export async function toWav16k(recording: Blob): Promise<Blob> {
  const ctx = new AudioContext();
  let decoded: AudioBuffer;
  try { decoded = await ctx.decodeAudioData(await recording.arrayBuffer()); } finally { void ctx.close(); }
  const length = Math.max(1, Math.ceil(decoded.duration * WHISPER_RATE));
  const off = new OfflineAudioContext(1, length, WHISPER_RATE);
  const src = off.createBufferSource();
  // Mixed down first so the resampler sees one channel.
  const mono = off.createBuffer(1, decoded.length, decoded.sampleRate);
  mono.copyToChannel(downmix(Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i))) as Float32Array<ArrayBuffer>, 0);
  src.buffer = mono;
  src.connect(off.destination);
  src.start();
  const out = await off.startRendering();
  return new Blob([encodeWav(out.getChannelData(0), WHISPER_RATE)], { type: 'audio/wav' });
}

/** What a getUserMedia failure means to the person. */
export function recordError(e: unknown): string {
  const name = (e as { name?: string })?.name || '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'The microphone is blocked: allow it from the icon in the address bar.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone found.';
  return `Couldn't record: ${(e as Error)?.message || name || e}`;
}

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

/** Local dictation stops by itself once you've spoken and then paused this long. */
export const WHISPER_PAUSE_MS = 2000;
/** …or when nothing has been said for this long after starting. */
export const WHISPER_NO_SPEECH_MS = 8000;

/**
 * Tells when someone has finished speaking, from the microphone's loudness (RMS, 0..1) sampled
 * every ~100 ms. The first samples set the room's noise floor; speech is well above it. Once
 * there's been speech, a pause of `pauseMs` means done; with no speech at all, `noSpeechMs`.
 */
export class PauseDetector {
  /** Speech has been heard since the start. */
  heard = false;
  private floor = Infinity;
  private start = -1;
  private lastLoud = -1;
  private samples = 0;

  constructor(private readonly pauseMs = WHISPER_PAUSE_MS, private readonly noSpeechMs = WHISPER_NO_SPEECH_MS) {}

  /** One loudness sample at time `t` (ms). 'done' after a pause that follows speech; 'nothing' when no speech came. */
  feed(rms: number, t: number): 'done' | 'nothing' | null {
    if (this.start < 0) this.start = t;
    this.samples++;
    // The quietest of the first few samples is the room (a mic that starts mid-word still finds it later).
    if (this.samples <= 5 || rms < this.floor) this.floor = Math.min(this.floor, rms);
    const loud = rms > Math.max(0.01, this.floor * 3);
    if (loud && this.samples > 2) { this.heard = true; this.lastLoud = t; }
    if (this.heard) return t - this.lastLoud >= this.pauseMs ? 'done' : null;
    return t - this.start >= this.noSpeechMs ? 'nothing' : null;
  }
}

/** The loudness (RMS) of one block of samples. */
export function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}
