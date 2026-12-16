import { Injectable, computed, inject, signal } from '@angular/core';
import type { DictationStatus } from '../../../../shared/api';
import { ApiService } from './api.service';
import { DICTATION_ENGINE_KEY, type DictationEngine } from './dictation';
import { lsGet, lsSet } from './util';

/**
 * Which dictation engine this browser uses (Settings › Dictation; Chrome's by default), and the
 * dashboard's local whisper.cpp: installed, its model downloaded, a download in progress.
 */
@Injectable({ providedIn: 'root' })
export class DictationService {
  private readonly api = inject(ApiService);
  readonly engine = signal<DictationEngine>(lsGet(DICTATION_ENGINE_KEY) === 'whisper' ? 'whisper' : 'chrome');
  readonly status = signal<DictationStatus | null>(null);
  /** Local dictation can run: whisper-server is installed and its model is here. */
  readonly whisperReady = computed(() => { const s = this.status(); return !!s && s.available && !!s.server && s.modelReady; });
  private poll: ReturnType<typeof setTimeout> | null = null;

  setEngine(e: DictationEngine): void {
    lsSet(DICTATION_ENGINE_KEY, e);
    this.engine.set(e);
    if (e === 'whisper') void this.load();
  }

  async load(): Promise<DictationStatus | null> {
    try {
      const s = await this.api.get<DictationStatus>('/api/dictation');
      this.status.set(s);
      // A model download going: follow it until it's done.
      if (this.poll) clearTimeout(this.poll);
      this.poll = s.download && !s.download.done ? setTimeout(() => void this.load(), 1000) : null;
      return s;
    } catch {
      return null;
    }
  }

  /** Opens a terminal that installs whisper.cpp (the server's command). */
  async install(): Promise<{ opened: boolean; command: string }> {
    return this.api.post<{ opened: boolean; command: string }>('/api/dictation/install');
  }

  async downloadModel(): Promise<void> {
    this.status.set(await this.api.post<DictationStatus>('/api/dictation/model'));
    void this.load();
  }

  async cancelDownload(): Promise<void> {
    this.status.set(await this.api.post<DictationStatus>('/api/dictation/cancel'));
  }

  /** The text in a 16 kHz mono WAV, from the dashboard's whisper-server. */
  async transcribe(wav: Blob): Promise<string> {
    return (await this.api.upload<{ text: string }>('/api/transcribe', wav)).text;
  }
}
