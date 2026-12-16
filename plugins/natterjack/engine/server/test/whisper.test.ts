// Local dictation (whisper.ts): picking a model, installing, downloading it, and transcribing
// through whisper-server (a fake fetch stands in for the download and the server).

import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { WHISPER_BUILD, WHISPER_MODELS, WHISPER_WIN_ZIP_SHA256, Whisper, cleanTranscript, findWhisperServer, isWav, pickModel, psQuoted, whisperInstallCommand, whisperPrompt } from "../src/whisper.ts";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dash-whisper-"));
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

/** A minimal 16-bit mono WAV header plus some samples. */
function wav(samples = 160): Buffer {
  const data = Buffer.alloc(samples * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1"); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8, "latin1");
  h.write("fmt ", 12, "latin1"); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1"); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

test("pickModel: small.en on Apple silicon with 16 GB or more, base.en everywhere else", () => {
  assert.equal(pickModel({ memoryGb: 32, gpus: [{ name: "Apple M3", vramGb: 24, unified: true, vendor: "apple" }] }), "small.en");
  assert.equal(pickModel({ memoryGb: 8, gpus: [{ name: "Apple M1", vramGb: 6, unified: true, vendor: "apple" }] }), "base.en");
  assert.equal(pickModel({ memoryGb: 64, gpus: [{ name: "RTX 4090", vramGb: 24, vendor: "nvidia" }] }), "base.en", "the Windows build runs on the CPU");
  assert.equal(pickModel(null), "base.en");
});

test("whisperInstallCommand: Windows gets the pinned build, refused unless its hash matches; macOS Homebrew; Linux builds it", () => {
  const win = whisperInstallCommand("C:\\Users\\a\\.natterjack\\whisper", "win32")!;
  assert.match(win, new RegExp(`releases/download/${WHISPER_BUILD}/whisper-bin-x64\\.zip`));
  assert.ok(win.includes(WHISPER_WIN_ZIP_SHA256));
  assert.match(win, /-ne '[0-9a-f]{64}'\) \{ Remove-Item \$zip; throw/);
  assert.ok(win.includes("C:\\Users\\a\\.natterjack\\whisper\\bin"));
  // A home with a quote in it stays inside PowerShell's single-quoted strings.
  assert.equal(psQuoted("C:\\Users\\O'Neil \u2019x"), "C:\\Users\\O''Neil \u2019\u2019x");
  assert.ok(whisperInstallCommand("C:\\Users\\O'Neil\\.natterjack\\whisper", "win32")!.includes("'C:\\Users\\O''Neil\\.natterjack\\whisper\\bin'"));
  assert.equal(whisperInstallCommand("/h", "darwin"), "brew install whisper-cpp");
  assert.equal(whisperInstallCommand("/h", "linux"), null);
});

test("findWhisperServer: the one installed here first, then PATH, else null", () => {
  const exe = process.platform === "win32" ? "whisper-server.exe" : "whisper-server";
  const home = fs.mkdtempSync(path.join(TMP, "home-"));
  const onPath = fs.mkdtempSync(path.join(TMP, "path-"));
  assert.equal(findWhisperServer(home, onPath), null);
  fs.writeFileSync(path.join(onPath, exe), "");
  assert.equal(findWhisperServer(home, onPath), path.join(onPath, exe));
  fs.mkdirSync(path.join(home, "bin"));
  fs.writeFileSync(path.join(home, "bin", exe), "");
  assert.equal(findWhisperServer(home, onPath), path.join(home, "bin", exe));
});

test("cleanTranscript, whisperPrompt and isWav", () => {
  assert.equal(cleanTranscript(" [BLANK_AUDIO]\n Check the   Jira board. (silence) "), "Check the Jira board.");
  assert.equal(whisperPrompt([" Natterjack", "", "Roam"]), "Words that may come up: Natterjack, Roam.");
  assert.equal(whisperPrompt([]), "");
  assert.equal(isWav(wav()), true);
  assert.equal(isWav(Buffer.from("not audio at all, just some text that is long enough to pass")), false);
});

/** A fetch whose body streams `bytes` in two chunks. */
function streaming(bytes: Buffer, status = 200): typeof fetch {
  return (async () => {
    const half = Math.floor(bytes.length / 2);
    const body = (async function* () { yield new Uint8Array(bytes.subarray(0, half)); yield new Uint8Array(bytes.subarray(half)); })();
    return { ok: status < 400, status, body } as unknown as Response;
  }) as typeof fetch;
}

async function settled(w: Whisper) {
  for (let i = 0; i < 200 && !w.status().download?.done; i++) await new Promise((r) => setTimeout(r, 10));
  return w.status();
}

test("downloadModel: kept only when its size and SHA-256 match; otherwise nothing is left behind", async () => {
  const m = WHISPER_MODELS["base.en"];
  const saved = { bytes: m.bytes, sha256: m.sha256 };
  after(() => Object.assign(m, saved));
  const good = crypto.randomBytes(4096);
  m.bytes = good.length;
  m.sha256 = crypto.createHash("sha256").update(good).digest("hex");

  const w = new Whisper(fs.mkdtempSync(path.join(TMP, "home-")));
  w.fetch = streaming(Buffer.from(crypto.randomBytes(4096)));
  w.downloadModel();
  let s = await settled(w);
  assert.match(s.download!.error!, /doesn't match the expected file/);
  assert.equal(s.modelReady, false);
  assert.deepEqual(fs.readdirSync(path.join(w.home, "models")), [], "no .part left");

  w.fetch = streaming(Buffer.concat([good, Buffer.from("extra")]));
  w.downloadModel();
  s = await settled(w);
  assert.match(s.download!.error!, /bigger than expected/);

  w.fetch = streaming(Buffer.alloc(0), 404);
  w.downloadModel();
  s = await settled(w);
  assert.match(s.download!.error!, /HTTP 404/);

  w.fetch = streaming(good);
  w.downloadModel();
  s = await settled(w);
  assert.equal(s.download!.error, null);
  assert.equal(s.modelReady, true);
  assert.deepEqual(fs.readFileSync(w.modelFile()), good);
});

test("transcribe: says what's missing before starting, then sends the WAV with the prompt and tidies the text", async () => {
  const w = new Whisper(fs.mkdtempSync(path.join(TMP, "home-")));
  after(() => w.stop());
  await assert.rejects(() => w.transcribe(Buffer.from("x".repeat(100))), /isn't WAV audio/);
  w.findServer = () => null;
  await assert.rejects(() => w.transcribe(wav()), /whisper\.cpp isn't installed/);
  w.findServer = () => path.join(TMP, "whisper-server");
  await assert.rejects(() => w.transcribe(wav()), /isn't downloaded yet/);

  // whisper-server already up: a fake one answers.
  (w as any).proc = { kill() {} };
  (w as any).base = "http://127.0.0.1:1";
  const sent: { url: string; fields: Record<string, unknown> }[] = [];
  let answer: { status: number; body: string } = { status: 200, body: JSON.stringify({ text: " [BLANK_AUDIO] Ship the  Roam fix. " }) };
  w.fetch = (async (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    const fields: Record<string, unknown> = {};
    for (const [k, v] of form.entries()) fields[k] = typeof v === "string" ? v : `blob:${(v as Blob).type}:${(v as Blob).size}`;
    sent.push({ url, fields });
    return { ok: answer.status < 400, status: answer.status, text: async () => answer.body } as Response;
  }) as typeof fetch;
  assert.equal(await w.transcribe(wav(), "Words that may come up: Roam."), "Ship the Roam fix.");
  assert.equal(sent[0].url, "http://127.0.0.1:1/inference");
  assert.deepEqual(sent[0].fields, { file: `blob:audio/wav:${wav().length}`, response_format: "json", temperature: "0", prompt: "Words that may come up: Roam." });
  await w.transcribe(wav());
  assert.equal("prompt" in sent[1].fields, false, "no prompt when the workspace lists no words");
  answer = { status: 500, body: "model failed" };
  await assert.rejects(() => w.transcribe(wav()), /answered 500: model failed/);
  answer = { status: 200, body: JSON.stringify({ error: "bad audio" }) };
  await assert.rejects(() => w.transcribe(wav()), /bad audio/);
});

test("two dashboards downloading the same model don't share a temporary file", async () => {
  const m = WHISPER_MODELS["base.en"];
  const saved = { bytes: m.bytes, sha256: m.sha256 };
  after(() => Object.assign(m, saved));
  const good = crypto.randomBytes(8192);
  m.bytes = good.length;
  m.sha256 = crypto.createHash("sha256").update(good).digest("hex");
  const home = fs.mkdtempSync(path.join(TMP, "home-"));
  const a = new Whisper(home), b = new Whisper(home);
  a.fetch = streaming(good);
  b.fetch = streaming(good);
  a.downloadModel();
  b.downloadModel();
  const [sa, sb] = [await settled(a), await settled(b)];
  assert.equal(sa.download!.error, null);
  assert.equal(sb.download!.error, null);
  assert.deepEqual(fs.readFileSync(a.modelFile()), good);
  assert.deepEqual(fs.readdirSync(path.join(home, "models")), ["ggml-base.en.bin"]);
});

test("a whisper-server still loading its model is tracked: stopping kills it, and it's never published", async () => {
  const home = fs.mkdtempSync(path.join(TMP, "home-"));
  const w = new Whisper(home);
  w.findServer = () => path.join(home, "whisper-server");
  w.modelReady = () => true;
  const killed: string[] = [];
  const fake = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: () => { killed.push("kill"); fake.emit("exit"); return true; } });
  w.spawnServer = () => fake as any;
  w.fetch = (async () => { throw new Error("still loading"); }) as typeof fetch;
  const pending = w.transcribe(wav());
  for (let i = 0; i < 100 && !(w as any).proc; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((w as any).proc, fake, "tracked from spawn, before it's ready");
  w.stop();
  await assert.rejects(pending, /Dictation stopped/);
  assert.deepEqual(killed, ["kill"]);
  assert.equal(w.status().running, false);
});
