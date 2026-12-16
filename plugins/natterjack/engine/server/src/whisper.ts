/**
 * Dictation, phase 2: local speech-to-text with whisper.cpp (github.com/ggml-org/whisper.cpp).
 * The audio never leaves this computer: the browser records, converts it to 16 kHz mono WAV and
 * POSTs it to /api/transcribe; the dashboard hands it to a whisper-server it runs on 127.0.0.1
 * and returns the text. The audio is held in memory for that one request and never written to
 * disk.
 *
 * Install (a terminal, as the Machine page does): Windows downloads a pinned whisper.cpp build
 * (checked against its SHA-256) into ~/.natterjack/whisper/bin; macOS uses Homebrew's
 * whisper-cpp; on Linux, build it or put whisper-server on PATH. The model is downloaded by the
 * dashboard (Settings › Dictation), checked against its published size and SHA-256, into
 * ~/.natterjack/whisper/models. Both are shared by every workspace on the machine.
 *
 * whisper-server starts on the first transcription (loading the model takes a few seconds) and
 * stops after WHISPER_IDLE_MS without one, or when the dashboard exits.
 */

import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Hardware } from "./hardware.ts";

/** The whisper.cpp build Windows installs, and its zip's SHA-256 (the release's whisper-bin-x64.zip). */
export const WHISPER_BUILD = "b5907";
export const WHISPER_WIN_ZIP_SHA256 = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b";
const WIN_ZIP_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_BUILD}/whisper-bin-x64.zip`;

export type WhisperModelName = "base.en" | "small.en";
/** The English models: base.en is fast on any CPU; small.en is more accurate and wants a fast machine. */
export const WHISPER_MODELS: Record<WhisperModelName, { file: string; url: string; bytes: number; sha256: string; label: string }> = {
  "base.en": {
    file: "ggml-base.en.bin", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin",
    bytes: 147964211, sha256: "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002", label: "base.en (148 MB, fast on any computer)",
  },
  "small.en": {
    file: "ggml-small.en.bin", url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin",
    bytes: 487614201, sha256: "c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d", label: "small.en (488 MB, more accurate)",
  },
};

/** How long whisper-server stays up after the last transcription. */
export const WHISPER_IDLE_MS = 10 * 60_000;
/** The largest recording /api/transcribe takes: about 5 minutes of 16 kHz mono 16-bit WAV. */
export const TRANSCRIBE_MAX_BYTES = 10 * 1024 * 1024;

const IS_WIN = process.platform === "win32";
const EXE = IS_WIN ? "whisper-server.exe" : "whisper-server";

/** Where the binary (Windows) and models live: NATTERJACK_WHISPER_DIR, else ~/.natterjack/whisper. */
export function whisperHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.NATTERJACK_WHISPER_DIR || path.join(os.homedir(), ".natterjack", "whisper");
}

/**
 * The model that suits this machine: small.en on Apple silicon with 16 GB or more (Homebrew's
 * build runs on its GPU), else base.en. The Windows build installed here runs on the CPU, where
 * small.en takes several seconds for a sentence.
 */
export function pickModel(hw: Pick<Hardware, "memoryGb" | "gpus"> | null): WhisperModelName {
  if (hw && hw.memoryGb >= 16 && hw.gpus.some((g) => g.vendor === "apple")) return "small.en";
  return "base.en";
}

/** The terminal command that installs whisper-server on this OS, or null where it has to be built. */
export function whisperInstallCommand(home = whisperHome(), platform = process.platform): string | null {
  if (platform === "darwin") return "brew install whisper-cpp";
  if (platform !== "win32") return null;
  // A PowerShell command: Windows paths whatever OS built it (the tests run everywhere), each
  // quote PowerShell ends a single-quoted string on doubled (C:\Users\O'Neil).
  const bin = psQuoted(path.win32.join(home, "bin"));
  // Downloads the pinned build, refuses it unless the hash matches, and keeps only Release/'s files.
  return [
    `$ErrorActionPreference = 'Stop'`,
    `$zip = Join-Path $env:TEMP 'whisper-${WHISPER_BUILD}.zip'`,
    `Invoke-WebRequest -UseBasicParsing '${WIN_ZIP_URL}' -OutFile $zip`,
    `if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne '${WHISPER_WIN_ZIP_SHA256}') { Remove-Item $zip; throw 'The download does not match the expected whisper.cpp build.' }`,
    `$tmp = Join-Path $env:TEMP 'whisper-${WHISPER_BUILD}'`,
    `Expand-Archive -Force $zip $tmp`,
    `New-Item -ItemType Directory -Force '${bin}' | Out-Null`,
    `Copy-Item -Force (Join-Path $tmp 'Release\\*') '${bin}'`,
    `Remove-Item -Recurse -Force $zip, $tmp`,
    `Write-Host 'whisper.cpp ${WHISPER_BUILD} is installed in ${bin}'`,
  ].join("; ");
}

/** Text for inside a PowerShell single-quoted string: its quote characters (' and the curly ones it also accepts) doubled. */
export function psQuoted(s: string): string {
  return s.replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q);
}

/** whisper-server: the one installed here, else one on PATH (Homebrew's), else null. */
export function findWhisperServer(home = whisperHome(), envPath = process.env.PATH || ""): string | null {
  const local = path.join(home, "bin", EXE);
  if (fs.existsSync(local)) return local;
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    const p = path.join(dir, EXE);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** The text whisper-server sends back, tidied: no blank-audio markers, one space between words. */
export function cleanTranscript(text: string): string {
  return String(text || "")
    .replace(/\[(BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE)\]|\((?:silence|music|inaudible)\)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The initial prompt: the workspace's own words (product and team names) so whisper spells them right. */
export function whisperPrompt(words: string[]): string {
  const list = words.map((w) => String(w).trim()).filter(Boolean).slice(0, 60);
  return list.length ? `Words that may come up: ${list.join(", ")}.` : "";
}

/** Is this a 16-bit PCM WAV (what the page sends)? A cheap check before it goes to whisper-server. */
export function isWav(data: Buffer): boolean {
  return data.length > 44 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WAVE";
}

export interface ModelDownload { model: WhisperModelName; received: number; total: number; error: string | null; done: boolean }

export interface WhisperStatus {
  /** whisper-server's path, or null when it isn't installed. */
  server: string | null;
  /** The model this machine uses, and whether it's downloaded. */
  model: WhisperModelName;
  modelLabel: string;
  modelReady: boolean;
  download: ModelDownload | null;
  running: boolean;
  /** How to install whisper-server here: a terminal command, or null (build it: see the docs). */
  canInstall: boolean;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

export class Whisper {
  home: string;
  /** The model in use (pickModel from the hardware, set once it's known). */
  model: WhisperModelName = "base.en";
  private download: ModelDownload | null = null;
  private abort: AbortController | null = null;
  private proc: ChildProcess | null = null;
  private base: string | null = null;
  private starting: Promise<string> | null = null;
  private idle: NodeJS.Timeout | null = null;
  /** Bumped by stop(): a start from before it gives up. */
  private gen = 0;
  /** Overridable in tests. */
  findServer: () => string | null;
  fetch: typeof fetch = (input, init) => fetch(input, init);
  spawnServer: (exe: string, args: string[]) => ChildProcess = (exe, args) =>
    spawn(exe, args, { cwd: path.dirname(exe), stdio: ["ignore", "ignore", "pipe"], windowsHide: true });

  constructor(home = whisperHome()) {
    this.home = home;
    this.findServer = () => findWhisperServer(this.home);
    process.once("exit", () => this.stop());
  }

  modelFile(name: WhisperModelName = this.model): string {
    return path.join(this.home, "models", WHISPER_MODELS[name].file);
  }

  modelReady(name: WhisperModelName = this.model): boolean {
    try { return fs.statSync(this.modelFile(name)).size === WHISPER_MODELS[name].bytes; } catch { return false; }
  }

  status(): WhisperStatus {
    return {
      server: this.findServer(),
      model: this.model,
      modelLabel: WHISPER_MODELS[this.model].label,
      modelReady: this.modelReady(),
      download: this.download,
      running: !!this.proc,
      canInstall: !!whisperInstallCommand(this.home),
    };
  }

  /** Start downloading the model (no-op while one is going or when it's already here). Progress is in status(). */
  downloadModel(): void {
    const name = this.model;
    if (this.modelReady(name) || (this.download && !this.download.done)) return;
    const m = WHISPER_MODELS[name];
    const dl: ModelDownload = { model: name, received: 0, total: m.bytes, error: null, done: false };
    this.download = dl;
    this.abort = new AbortController();
    void this._download(name, dl, this.abort.signal).catch((e) => { dl.error = (e as Error).message || String(e); dl.done = true; });
  }

  cancelDownload(): void { this.abort?.abort(); }

  private async _download(name: WhisperModelName, dl: ModelDownload, signal: AbortSignal): Promise<void> {
    const m = WHISPER_MODELS[name];
    const file = this.modelFile(name);
    // Its own temporary file: another workspace's dashboard may be downloading the same model.
    const part = `${file}.${process.pid}-${crypto.randomBytes(4).toString("hex")}.part`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const res = await this.fetch(m.url, { signal });
    if (!res.ok || !res.body) throw new Error(`The model download failed (HTTP ${res.status}).`);
    const hash = crypto.createHash("sha256");
    // Awaited writes: a full disk or a permission error is this download's error, not a crash.
    let out: fs.promises.FileHandle | null = null;
    try {
      out = await fs.promises.open(part, "w");
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        dl.received += chunk.length;
        if (dl.received > m.bytes) throw new Error("The model download is bigger than expected.");
        await out.write(chunk);
      }
      await out.close();
      out = null;
      if (dl.received !== m.bytes || hash.digest("hex") !== m.sha256) throw new Error("The downloaded model doesn't match the expected file.");
      fs.renameSync(part, file);
      dl.done = true;
    } catch (e) {
      await out?.close().catch(() => {});
      fs.rmSync(part, { force: true });
      throw signal.aborted ? new Error("Download cancelled.") : e;
    }
  }

  /** whisper-server's base URL, starting it (and waiting for the model to load) if it isn't up. */
  private ensureServer(): Promise<string> {
    if (this.proc && this.base) return Promise.resolve(this.base);
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async _start(): Promise<string> {
    const gen = this.gen;
    const exe = this.findServer();
    if (!exe) throw new Error("whisper.cpp isn't installed: set it up in Settings › Dictation.");
    if (!this.modelReady()) throw new Error("The speech model isn't downloaded yet: download it in Settings › Dictation.");
    const port = await freePort();
    if (gen !== this.gen) throw new Error("Dictation stopped.");
    const threads = Math.max(1, Math.min(8, os.cpus().length - 1));
    const proc = this.spawnServer(exe, ["-m", this.modelFile(), "--host", "127.0.0.1", "--port", String(port), "-t", String(threads)]);
    let err = "";
    proc.stderr?.on("data", (d) => { err = (err + d).slice(-2000); });
    let exited = false;
    proc.on("exit", () => { exited = true; if (this.proc === proc) { this.proc = null; this.base = null; } });
    proc.on("error", (e) => { exited = true; err = e.message; });
    // Tracked from now, not once it's ready: stop() (or the dashboard exiting) while the model loads kills it.
    this.proc = proc;
    const base = `http://127.0.0.1:${port}`;
    const until = Date.now() + 60_000;
    while (Date.now() < until) {
      if (gen !== this.gen) throw new Error("Dictation stopped.");
      if (exited) throw new Error(`whisper-server stopped: ${err.trim().split("\n").slice(-2).join(" ") || "no output"}`);
      try {
        const r = await this.fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) });
        if (r.ok && gen === this.gen && this.proc === proc) { this.base = base; this.armIdle(); return base; }
      } catch { /* still loading */ }
      await new Promise((r) => setTimeout(r, 300));
    }
    if (this.proc === proc) this.stop();
    else proc.kill();
    throw new Error("whisper-server didn't start within a minute.");
  }

  /** The text in a 16 kHz mono WAV. The audio is only in memory, for this call. */
  async transcribe(wav: Buffer, prompt = ""): Promise<string> {
    if (!isWav(wav)) throw new Error("That isn't WAV audio.");
    const base = await this.ensureServer();
    this.armIdle();
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
    form.append("response_format", "json");
    form.append("temperature", "0");
    if (prompt) form.append("prompt", prompt);
    const r = await this.fetch(`${base}/inference`, { method: "POST", body: form, signal: AbortSignal.timeout(120_000) });
    const text = await r.text();
    if (!r.ok) throw new Error(`whisper-server answered ${r.status}: ${text.slice(0, 200)}`);
    let data: any = null;
    try { data = JSON.parse(text); } catch { throw new Error("whisper-server sent something other than JSON."); }
    if (data?.error) throw new Error(String(data.error));
    return cleanTranscript(data?.text || "");
  }

  private armIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), WHISPER_IDLE_MS);
    this.idle.unref();
  }

  stop(): void {
    this.gen++; // a start still waiting for the model can't publish a stopped server
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const p = this.proc;
    this.proc = null;
    this.base = null;
    try { p?.kill(); } catch { /* already gone */ }
  }
}
