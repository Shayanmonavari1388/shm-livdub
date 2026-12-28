import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  encodeWav,
  decodeWav,
  normalizePersian,
  buildTranslatePrompt,
  cleanLlamaOutput,
  LocalPipeline,
  probePipeline,
  readInstalled,
  writeInstalled,
  modelPath,
  tinyAsrLanguage,
  cleanSpeechText,
  speechChunks,
} from '../runtime/src/pipeline.js';
import { getModel } from '../runtime/src/registry.js';

test('WAV encode and decode keep the samples and the rate', () => {
  const pcm = new Int16Array(16000);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = Math.round(10000 * Math.sin(i / 20));
  const wav = encodeWav(pcm, 16000);
  const back = decodeWav(wav);
  assert.equal(back.sampleRate, 16000);
  assert.equal(back.pcm.length, pcm.length);
  assert.deepEqual(Array.from(back.pcm.subarray(0, 100)), Array.from(pcm.subarray(0, 100)));
});

test('a stereo WAV is downmixed to mono', () => {
  const frames = 2;
  const data = Buffer.alloc(frames * 4);
  data.writeInt16LE(1000, 0);
  data.writeInt16LE(3000, 2);
  data.writeInt16LE(-1000, 4);
  data.writeInt16LE(-3000, 6);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(22050, 24);
  header.writeUInt32LE(22050 * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const decoded = decodeWav(Buffer.concat([header, data]));
  assert.equal(decoded.sampleRate, 22050);
  assert.deepEqual(Array.from(decoded.pcm), [2000, -2000]);
});

test('Persian text is cleaned for speech', () => {
  assert.equal(normalizePersian('سلام دوستان'), 'سلام دوستان');
  assert.equal(normalizePersian('كتاب'), 'کتاب');
  assert.equal(normalizePersian('علي'), 'علی');
  assert.ok(normalizePersian('کتاب ها').includes('\u200C'));
  assert.ok(normalizePersian('می روم').includes('می\u200C'));
  assert.equal(normalizePersian('سال 1403'), 'سال ۱۴۰۳');
});

test('the translation prompt names both languages and asks for the sentence only', () => {
  const prompt = buildTranslatePrompt({ text: 'hello', sourceLang: 'en', targetLang: 'fa' });
  assert.match(prompt, /Persian/);
  assert.match(prompt, /Return the translation only/);
  assert.match(prompt, /spoken/);
  assert.match(prompt, /hello/);
});

test('the translation prompt carries context and a length limit for dubbing', () => {
  const prompt = buildTranslatePrompt({
    text: 'and the new one',
    sourceLang: 'en',
    targetLang: 'fa',
    maxWords: 4,
    context: [{ source: 'Here is the old microphone.', target: 'این میکروفون قدیمی است.' }],
  });
  assert.match(prompt, /at most 4 words/);
  assert.match(prompt, /Here is the old microphone\./);
  assert.match(prompt, /این میکروفون قدیمی است\./);
});

test('Gemma gets its own chat turns, with the rule before the changing text', () => {
  const prompt = buildTranslatePrompt({
    text: 'hello',
    sourceLang: 'en',
    targetLang: 'fa',
    modelId: 'gemma-3-4b-it-q4',
    maxWords: 4,
  });
  assert.match(prompt, /^<start_of_turn>user\n/);
  assert.match(prompt, /<end_of_turn>\n<start_of_turn>model\n$/);
  assert.match(prompt, /Return the translation only/);
  assert.match(prompt, /Text: hello/);
  assert.ok(!prompt.includes('<|im_start|>'), 'Gemma must not get ChatML tokens');
  assert.equal(cleanLlamaOutput('سلام<end_of_turn>', prompt), 'سلام');
});

test('llama.cpp output is cleaned of the prompt and of noise lines', () => {
  const prompt = 'Text: hello\nTranslation:';
  const raw = `Text: hello\nTranslation:\nسلام دوست من\n[end of text]`;
  assert.equal(cleanLlamaOutput(raw, prompt), 'سلام دوست من');
});

test('a pipeline without engines reports every missing part', async () => {
  const models = { stt: null, translate: null, tts: null };
  const probe = await probePipeline({ engines: {}, models, modelsDir: '/tmp/none' });
  assert.equal(probe.ready, false);
  assert.deepEqual(probe.missing.sort(), [
    'stt-engine',
    'stt-model',
    'translate-engine',
    'translate-model',
    'tts-engine',
    'tts-model',
  ]);
});

test('processSegment refuses to run before the engines are installed', async () => {
  const pipeline = new LocalPipeline({ engines: {}, models: {}, modelsDir: '/tmp/none' });
  await assert.rejects(pipeline.processSegment(new Int16Array(1600)), /not-ready/);
});

test('a local engine stops at once when the job is cancelled', async (t) => {
  if (process.platform === 'win32') {
    t.skip('the slow engine stub needs a POSIX shell');
    return;
  }
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-cancel-'));
  try {
    const slow = join(dir, 'slow-engine.sh');
    await fs.writeFile(slow, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    const modelsDir = join(dir, 'models');
    for (const stage of ['stt', 'translate', 'tts']) {
      await fs.mkdir(join(modelsDir, stage, 'm'), { recursive: true });
      await fs.writeFile(join(modelsDir, stage, 'm', 'model.bin'), 'x');
    }
    const engines = {
      stt: { available: true, path: slow },
      translate: { available: true, path: slow },
      tts: { available: true, path: slow },
    };
    const models = {
      stt: { id: 'stt', file: 'model.bin' },
      translate: { id: 'translate', file: 'model.bin' },
      tts: { id: 'tts', file: 'model.bin' },
    };
    const calls = [
      ['stt', (pipeline, signal) => pipeline.transcribe(new Int16Array(1600), { signal })],
      ['translate', (pipeline, signal) => pipeline.translate('Hello', { signal })],
      ['tts', (pipeline, signal) => pipeline.speak('سلام', { signal })],
    ];
    for (const [stage, run] of calls) {
      const pipeline = new LocalPipeline({ engines, models, modelsDir });
      const controller = new AbortController();
      const started = Date.now();
      const pending = run(pipeline, controller.signal);
      setTimeout(() => controller.abort(), 120);
      await assert.rejects(pending, (error) => {
        assert.equal(error.code, 'cancelled', `${stage}: ${error.message}`);
        return true;
      });
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 2000, `${stage} took ${elapsed} ms to stop`);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

test('the installed map round-trips and model paths follow it', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-models-'));
  const entry = { 'whisper-small': { id: 'whisper-small', stage: 'stt', file: join(dir, 'x.bin') } };
  await writeInstalled(dir, entry);
  assert.deepEqual(await readInstalled(dir), entry);
  const path = modelPath(dir, { id: 'piper-fa-gyro-medium', file: 'fa_IR-gyro-medium.onnx' });
  assert.equal(path, join(dir, 'piper-fa-gyro-medium', 'fa_IR-gyro-medium.onnx'));
});

test('the pipeline reports the real memory of its warm engines', () => {
  const base = { engines: {}, models: {}, modelsDir: '/models' };
  const both = new LocalPipeline({
    ...base,
    warm: { transcriber: { memoryMb: 320 }, translator: { memoryMb: 900 } },
  });
  assert.deepEqual(both.warmMemoryMb(), { sttMb: 320, translateMb: 900, totalMb: 1220 });

  assert.equal(new LocalPipeline(base).warmMemoryMb(), null);
  assert.equal(new LocalPipeline({ ...base, warm: { transcriber: {}, translator: {} } }).warmMemoryMb(), null);

  const partial = new LocalPipeline({ ...base, warm: { transcriber: { memoryMb: 100 } } });
  assert.deepEqual(partial.warmMemoryMb(), { sttMb: 100, translateMb: null, totalMb: 100 });
});


test('TinyASR language follows the source, with English/Persian automatic defaults', () => {
  const model = getModel('tinyasr-en-fa');
  assert.equal(tinyAsrLanguage(model, 'fa', 'en'), 'fa');
  assert.equal(tinyAsrLanguage(model, 'en', 'fa'), 'en');
  assert.equal(tinyAsrLanguage(model, 'auto', 'fa'), 'en');
  assert.equal(tinyAsrLanguage(model, 'auto', 'en'), 'fa');
});

test('the pipeline runs the TinyASR engine for the light model', async (t) => {
  if (process.platform === 'win32') {
    t.skip('the engine stub needs a POSIX shell');
    return;
  }
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-tinyasr-'));
  try {
    const cli = join(dir, 'tinyasr-cli');
    const argsFile = join(dir, 'args.txt');
    await fs.writeFile(
      cli,
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s\\n' '{"text":"سلام دنیا","language":"fa"}'\n`,
      { mode: 0o755 },
    );
    const modelsDir = join(dir, 'models');
    await fs.mkdir(join(modelsDir, 'tinyasr-en-fa'), { recursive: true });
    await fs.writeFile(join(modelsDir, 'tinyasr-en-fa', 'en-fa.tzf'), 'model');
    await fs.writeFile(join(modelsDir, 'tinyasr-en-fa', 'silero_vad.onnx'), 'vad');
    const pipeline = new LocalPipeline({
      engines: { stt: { available: true, tinyasrAvailable: true, tinyasrPath: cli } },
      models: { stt: getModel('tinyasr-en-fa') },
      modelsDir,
      sourceLang: 'fa',
      targetLang: 'en',
    });
    assert.equal(await pipeline.transcribe(new Int16Array(16000)), 'سلام دنیا');
    assert.equal(pipeline.paths.stt, 'tinyasr');
    const args = await fs.readFile(argsFile, 'utf8');
    assert.match(args, /en-fa\.tzf/);
    assert.match(args, /silero_vad\.onnx/);
    assert.match(args, /--language\nfa/);
    const probe = await probePipeline({
      engines: { stt: { available: true, tinyasrAvailable: true, tinyasrPath: cli } },
      models: { stt: getModel('tinyasr-en-fa') },
      modelsDir,
    });
    assert.equal(probe.missing.includes('stt-file'), false);
    assert.equal(probe.missing.includes('stt-engine'), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});


test('speech text is one clean line and long lines are chunked for piper', () => {
  assert.equal(cleanSpeechText('سلام\n«دوستان»\u0007'), 'سلام دوستان');
  const chunks = speechChunks('این یک جمله بسیار طولانی است که باید برای صدا به بخش‌های کوچک‌تر تقسیم شود تا موتور صدا آن را بدون خطا بخواند و دوبله کامل شود. '.repeat(4));
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 190));
});

test('a failing ganji voice falls back to another installed Persian voice', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-piper-fallback-'));
  try {
    for (const [id, file] of [
      ['piper-fa-ganji-medium', 'fa_IR-ganji-medium.onnx'],
      ['piper-fa-gyro-medium', 'fa_IR-gyro-medium.onnx'],
    ]) {
      await fs.mkdir(join(dir, id), { recursive: true });
      await fs.writeFile(join(dir, id, file), 'voice');
      await fs.writeFile(join(dir, id, `${file}.json`), '{}');
    }
    // Fake piper: fails for ganji, writes a real WAV for gyro. It also
    // records its arguments so the explicit config/espeak paths are proven.
    const binDir = join(dir, 'bin', 'tts');
    await fs.mkdir(join(binDir, 'espeak-ng-data'), { recursive: true });
    const fake = join(binDir, 'piper');
    await fs.writeFile(fake, `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(join(dir, 'piper-args.json'))}, JSON.stringify(args));
if (args.join(' ').includes('ganji')) { console.error('ganji failed'); process.exit(1); }
const out = args[args.indexOf('--output_file') + 1];
const pcm = Buffer.alloc(4410);
const header = Buffer.alloc(44);
header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
header.writeUInt32LE(22050, 24); header.writeUInt32LE(44100, 28); header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => fs.writeFileSync(out, Buffer.concat([header, pcm])));
`, { mode: 0o755 });
    const pipeline = new LocalPipeline({
      engines: { tts: { available: true, path: fake } },
      models: { tts: getModel('piper-fa-ganji-medium') },
      modelsDir: dir,
      targetLang: 'fa',
    });
    const audio = await pipeline.speak('سلام دوستان');
    assert.ok(audio.pcm.length > 0);
    const args = JSON.parse(await fs.readFile(join(dir, 'piper-args.json'), 'utf8'));
    assert.ok(args.includes('--config'), 'piper must get the voice config explicitly');
    assert.ok(args.includes('--espeak_data'), 'piper must get the espeak data path explicitly');
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
