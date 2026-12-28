/**
 * Local dubbing pipeline: PCM in -> text -> translation -> speech PCM out.
 *
 * Every step calls a real local program (TinyASR or whisper.cpp, llama.cpp, piper).
 * When a program or a model file is missing the pipeline fails with a clear
 * error code, so the extension can show the truth instead of silence.
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { execFile } from 'node:child_process';
import { runCommand } from './hardware.js';
import { encodeWav, decodeWav, durationMs } from './audio.js';
import { cancelError, raceCancel, throwIfCancelled } from './cancel.js';

export { encodeWav, decodeWav } from './audio.js';

const CLI_TIMEOUT_MS = 180000;

/* --------------------------- WAV helpers --------------------------- */
// The sample maths lives in audio.js, so the warm engines can use it too.

/* ----------------------- Persian text cleanup ---------------------- */

const ARABIC_TO_PERSIAN = { '\u064A': '\u06CC', '\u0643': '\u06A9', '\u0629': '\u0647', '\u06C0': '\u0647' };

/**
 * Normalise Persian text for speech: Arabic letters to Persian, a proper
 * half-space before plural and "mi" prefixes, and Latin digits to Persian.
 */
export function normalizePersian(text) {
  let value = String(text || '');
  for (const [from, to] of Object.entries(ARABIC_TO_PERSIAN)) {
    value = value.split(from).join(to);
  }
  value = value.replace(/[\u064B-\u0652]/g, ''); // remove diacritics
  // "کتاب ها" -> "کتاب‌ها": a half-space joins a plural or a suffix.
  value = value.replace(/(\S)\s+(ها|های|هایی|تر|ترین)(?=$|[\s.,!?؟،؛:])/g, '$1\u200C$2');
  // "می روم" -> "می‌روم".
  value = value.replace(/(^|\s)می\s+([آ-ی])/g, '$1می\u200C$2');
  value = value.replace(/[0-9]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
  value = value.replace(/\s+/g, ' ').trim();
  return value;
}


/** Text piper can safely read: one line, no control or markup characters. */
export function cleanSpeechText(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/[«»"“”]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split a long line so piper never receives one huge utterance. */
export function speechChunks(text, maxChars = 180) {
  const clean = cleanSpeechText(text);
  if (!clean) return [];
  const parts = clean.match(/[^.!?؟۔]+[.!?؟۔]?/g) || [clean];
  const chunks = [];
  for (const part of parts) {
    let rest = part.trim();
    while (rest.length > maxChars) {
      let cut = rest.lastIndexOf(' ', maxChars);
      if (cut < 40) cut = maxChars;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) chunks.push(rest);
  }
  return chunks.filter(Boolean);
}

/* --------------------------- the pipeline -------------------------- */

function modelsDirLayout(modelsDir) {
  return {
    dir: modelsDir,
    fileDir: (id) => join(modelsDir, id),
  };
}

/** Read <modelsDir>/installed.json, written by the installer. */
export async function readInstalled(modelsDir) {
  try {
    const text = await fs.readFile(join(modelsDir, 'installed.json'), 'utf8');
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

export async function writeInstalled(modelsDir, data) {
  await fs.mkdir(modelsDir, { recursive: true });
  await fs.writeFile(join(modelsDir, 'installed.json'), JSON.stringify(data, null, 2), 'utf8');
}

export function modelPath(modelsDir, model) {
  const layout = modelsDirLayout(modelsDir);
  const file = model && (model.runtimeFile || model.file);
  return file ? join(layout.fileDir(model.id), file) : null;
}

/** Extra runtime files a model needs next to its main file, e.g. TinyASR VAD. */
export function modelExtraPaths(modelsDir, model) {
  if (!model || !Array.isArray(model.extraFiles)) return [];
  return model.extraFiles.map((extra) =>
    join(modelsDir, model.id, extra.runtimeFile || extra.file),
  );
}

/**
 * TinyASR language packs recognise one named language at a time. With
 * automatic source detection, English is the source for a Persian dub and
 * Persian is the source for an English dub.
 */
export function tinyAsrLanguage(model, sourceLang = 'auto', targetLang = 'fa') {
  const languages = (model && model.languages) || [];
  if (sourceLang && sourceLang !== 'auto') return sourceLang;
  if (targetLang === 'fa' && languages.includes('en')) return 'en';
  if (targetLang === 'en' && languages.includes('fa')) return 'fa';
  return languages[0] || 'en';
}

/**
 * Translation prompt.
 *
 * Live dubbing has two extra needs that a plain "translate this" prompt does
 * not cover: the line must sound spoken, and it must be short enough for the
 * voice to read in the time the original line took. Earlier lines are passed
 * in so names and terms stay the same across the video.
 */
export function buildTranslatePrompt({
  text,
  sourceLang = 'auto',
  targetLang = 'fa',
  modelId = '',
  context = [],
  maxWords = 0,
}) {
  const target = targetLang === 'fa' ? 'Persian (Farsi)' : targetLang;
  const source = sourceLang === 'auto' ? 'the source language' : sourceLang;
  const rules = [
    `You dub live video into ${target}. Translate one spoken line from ${source} to ${target}.`,
    `Write natural spoken ${target}, the way a voice actor says it, not a literal translation.`,
    `Translate every word into ${target}. Only names, numbers and brands stay as they are.`,
    'Keep the meaning and the tone.',
    'Return the translation only: one line, no notes, no quotes, no explanation.',
  ];
  if (targetLang === 'fa') {
    // Small models sometimes answer with Latin transliteration ("salam").
    rules.push('Write Persian in Persian letters (ابجد). Never write Persian words in Latin letters.');
  }
  // These lines change with every segment.
  const notes = [];
  if (maxWords) notes.push(`Use at most ${maxWords} words so the voice fits the same time.`);
  if (Array.isArray(context) && context.length) {
    notes.push('Earlier lines, for continuity only. Do not translate them:');
    for (const item of context) {
      if (item && item.source && item.target) notes.push(`  ${item.source} => ${item.target}`);
    }
  }
  // Qwen models are trained on ChatML. A plain prompt makes them answer the
  // instruction instead of translating.
  if (/qwen/i.test(String(modelId || ''))) {
    // The system block stays byte-identical for every line, so llama.cpp can
    // reuse its cached tokens. Only the user turn changes, and it holds the
    // context so the line is still translated with its neighbours in mind.
    const user = [...notes, `Text: ${text}`].join('\n');
    return `<|im_start|>system\n${rules.join('\n')}<|im_end|>\n<|im_start|>user\n${user}<|im_end|>\n<|im_start|>assistant\n`;
  }
  if (/gemma/i.test(String(modelId || ''))) {
    // Gemma 3 has no system role: its template puts the instruction at the
    // start of the first user turn. A plain prompt makes the model continue
    // with more "Text: ..." examples instead of stopping after one line.
    const user = [rules.join('\n'), [...notes, `Text: ${text}`].join('\n')].join('\n\n');
    return `<start_of_turn>user\n${user}<end_of_turn>\n<start_of_turn>model\n`;
  }
  return [...rules, ...notes, `Text: ${text}`, 'Translation:'].join('\n');
}

/**
 * Remove the prompt echo, the stray lines and a stray "Translation:" label
 * from llama.cpp output.
 */
export function cleanLlamaOutput(raw, prompt) {
  let text = String(raw || '');
  if (prompt && text.includes(prompt)) text = text.slice(text.lastIndexOf(prompt) + prompt.length);
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^\[end of text\]$/i.test(line) &&
        !/^\[\s*prompt:/i.test(line) &&
        !/^>\s*(eof by user)?$/i.test(line) &&
        !/^<\|im_(start|end)\|>/.test(line) &&
        !/^(llama|ggml|system|user|assistant)\b/i.test(line),
    );
  return lines
    .join(' ')
    .replace(/<\|im_(start|end)\|>|<start_of_turn>|<end_of_turn>/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\s*(translation|ترجمه|ترجمه فارسی)\s*[:：]\s*/i, '')
    .replace(/^["'«]|["'»]$/g, '')
    .trim();
}

export class LocalPipeline {
  /**
   * @param {{engines:object, models:object, modelsDir:string, threads?:number,
   *          sourceLang?:string, targetLang?:string}} options
   *   models: {stt, translate, tts} registry entries that are installed
   */
  constructor({ engines, models, modelsDir, threads, sourceLang = 'auto', targetLang = 'fa', warm = null }) {
    this.engines = engines || {};
    this.models = models || {};
    this.modelsDir = modelsDir;
    this.threads = threads || Math.max(2, Math.min(8, cpus().length));
    this.sourceLang = sourceLang;
    this.targetLang = targetLang;
    // `warm` holds 
    // warm whisper-server and llama-server engines, when this build has them.
    this.warm = warm || null;
    // The last few lines give the translator context and the recogniser a
    // hint, so names stay the same across a video.
    this.history = [];
    this.lastText = '';
    this.paths = { stt: 'cli', translate: 'cli' };
    this.warmError = null;
  }

  missingParts() {
    const missing = [];
    for (const stage of ['stt', 'translate', 'tts']) {
      const engine = this.engines[stage];
      const model = this.models[stage];
      let engineAvailable = Boolean(engine && engine.available);
      if (stage === 'stt' && model && model.engine === 'tinyasr') {
        engineAvailable = Boolean(
          (engine && (engine.tinyasrAvailable || engine.tinyasrPath)) ||
            (this.engines.tinyasr && this.engines.tinyasr.available),
        );
      } else if (stage === 'stt' && model) {
        // A TinyASR-only install cannot run a Whisper model, and the reverse
        // is true too. Fake/legacy engine reports without the split fields
        // keep their old meaning.
        engineAvailable = Boolean(
          engine &&
            (engine.whisperAvailable !== undefined
              ? engine.whisperAvailable
              : engine.available),
        );
      }
      if (!engineAvailable) missing.push(`${stage}-engine`);
      if (!model) missing.push(`${stage}-model`);
    }
    return missing;
  }

  assertReady() {
    const missing = this.missingParts();
    if (missing.length) {
      const error = new Error(`local-runtime-not-ready: ${missing.join(', ')}`);
      error.code = 'not-ready';
      error.missing = missing;
      throw error;
    }
  }

  modelFile(stage) {
    const model = this.models[stage];
    const path = modelPath(this.modelsDir, model);
    if (!path) throw new Error(`model-file-missing:${stage}`);
    return path;
  }

  async #tempFile(suffix) {
    const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-'));
    return join(dir, `audio${suffix}`);
  }

  /** Speech to text: TinyASR one-shot, or whisper warm server / CLI. */
  async transcribe(int16, { signal = null } = {}) {
    throwIfCancelled(signal);
    const sttModel = this.models.stt || {};
    if (sttModel.engine === 'tinyasr') {
      return this.#transcribeTinyAsr(int16, signal);
    }
    if (this.warm && this.warm.transcriber) {
      try {
        const { text, ms } = await raceCancel(
          this.warm.transcriber.transcribe(encodeWav(int16, 16000), {
            language: this.sourceLang,
            prompt: this.lastText,
            signal,
          }),
          signal,
        );
        throwIfCancelled(signal);
        this.paths.stt = 'warm';
        this.lastSttMs = ms;
        if (!text) {
          const error = new Error('speech-not-recognised');
          error.code = 'no-speech';
          throw error;
        }
        this.lastText = text;
        return text;
      } catch (error) {
        if (signal && signal.aborted) throw cancelError();
        if (error.code === 'no-speech' || error.code === 'cancelled') throw error;
        this.warmError = `stt: ${error.message}`;
        this.paths.stt = 'cli';
      }
    }
    throwIfCancelled(signal);
    const wavPath = await this.#tempFile('.wav');
    const outBase = wavPath.replace(/\.wav$/, '');
    let text = '';
    try {
      await fs.writeFile(wavPath, encodeWav(int16, 16000));
      const args = [
        '-m',
        this.modelFile('stt'),
        '-f',
        wavPath,
        '-l',
        this.sourceLang === 'auto' ? 'auto' : this.sourceLang,
        '-t',
        String(this.threads),
        // Greedy decoding: about twice as fast as the default beam search and
        // good enough for short live segments.
        '-bs',
        '1',
        '-oj',
        '-of',
        outBase,
        '--no-prints',
      ];
      const result = await this.#run(this.engines.stt.path, args, null, signal);
      throwIfCancelled(signal);
      try {
        const json = JSON.parse(await fs.readFile(`${outBase}.json`, 'utf8'));
        text = (json.transcription || []).map((part) => part.text || '').join(' ').trim();
      } catch {
        text = String(result.stdout || '').trim();
      }
    } finally {
      await fs.rm(wavPath, { force: true }).catch(() => {});
      await fs.rm(`${outBase}.json`, { force: true }).catch(() => {});
    }
    if (!text) {
      const error = new Error('speech-not-recognised');
      error.code = 'no-speech';
      throw error;
    }
    this.lastText = text;
    return text;
  }

  /** Telegram TinyASR: wav -> text through the bundled tinyasr-cli. */
  async #transcribeTinyAsr(int16, signal = null) {
    throwIfCancelled(signal);
    const program =
      (this.engines.stt && this.engines.stt.tinyasrPath) ||
      (this.engines.tinyasr && this.engines.tinyasr.path);
    if (!program) {
      const error = new Error('local-runtime-not-ready: stt-engine');
      error.code = 'not-ready';
      error.missing = ['stt-engine'];
      throw error;
    }
    const modelFile = this.modelFile('stt');
    const vadFile = join(dirname(modelFile), 'silero_vad.onnx');
    const language = tinyAsrLanguage(this.models.stt, this.sourceLang, this.targetLang);
    const wavPath = await this.#tempFile('.wav');
    let text = '';
    try {
      await fs.writeFile(wavPath, encodeWav(int16, 16000));
      const result = await this.#run(
        program,
        [
          '--model', modelFile,
          '--vad', vadFile,
          '--language', language,
          '--threads', String(this.threads),
          '--beam', '4',
          wavPath,
        ],
        null,
        signal,
      );
      throwIfCancelled(signal);
      const raw = String(result.stdout || '').trim();
      try {
        const parsed = JSON.parse(raw);
        text = String(parsed.text || '').trim();
      } catch {
        text = raw;
      }
    } finally {
      await fs.rm(wavPath, { force: true }).catch(() => {});
    }
    if (!text) {
      const error = new Error('speech-not-recognised');
      error.code = 'no-speech';
      throw error;
    }
    this.paths.stt = 'tinyasr';
    this.lastText = text;
    return text;
  }

  /**
   * A translation that copies the source line, or answers in the wrong
   * script, is not a translation: dubbing it would read English aloud with
   * a Persian voice. Such an answer is retried once with a plainer prompt
   * and then reported, never dubbed as-is.
   */
  #translationLooksWrong(source, translated) {
    const clean = (value) => String(value || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!translated) return true;
    if (clean(source) && clean(source) === clean(translated)) return true;
    if (this.targetLang === 'fa' && !/[\u0600-\u06FF]/.test(translated)) return true;
    if (this.targetLang === 'en' && !/[A-Za-z]/.test(translated)) return true;
    return false;
  }

  /** llama.cpp: text -> translated text. Warm server first, one-shot after. */
  async translate(text, { signal = null } = {}) {
    const first = await this.#translateOnce(text, signal);
    if (!this.#translationLooksWrong(text, first)) return first;
    const retry = await this.#translateOnce(text, signal, { plain: true });
    if (!this.#translationLooksWrong(text, retry)) return retry;
    const error = new Error('translation-not-in-target-language');
    error.code = 'no-translation';
    throw error;
  }

  async #translateOnce(text, signal = null, { plain = false } = {}) {
    throwIfCancelled(signal);
    const model = this.models.translate || {};
    const words = String(text).split(/\s+/).filter(Boolean).length;
    // A dubbed line may be a little longer than the source, not twice as long.
    const maxWords = Math.max(5, Math.round(words * 1.15) + 1);
    const context = this.history
      .slice(-2)
      .map((item) => ({ source: item.sourceText, target: item.targetText }));
    const prompt = buildTranslatePrompt({
      text,
      sourceLang: this.sourceLang,
      targetLang: this.targetLang,
      modelId: model.id || model.name || '',
      context,
      maxWords,
    });
    const effectivePrompt = plain
      ? buildTranslatePrompt({
          text,
          sourceLang: this.sourceLang,
          targetLang: this.targetLang,
          modelId: model.id || model.name || '',
          context: [],
          maxWords: 0,
        })
      : prompt;
    const nPredict = Math.max(32, maxWords * 5);
    if (this.warm && this.warm.translator) {
      try {
        const { text: raw, ms } = await raceCancel(
          this.warm.translator.complete(effectivePrompt, {
            nPredict,
            stop: ['<|im_end|>', '<end_of_turn>', '\n\n'],
            signal,
          }),
          signal,
        );
        throwIfCancelled(signal);
        const cleanedWarm = cleanLlamaOutput(raw, effectivePrompt);
        if (cleanedWarm) {
          this.paths.translate = 'warm';
          this.lastTranslateMs = ms;
          return cleanedWarm;
        }
      } catch (error) {
        if (signal && signal.aborted) throw cancelError();
        if (error.code === 'cancelled') throw error;
        this.warmError = `translate: ${error.message}`;
        this.paths.translate = 'cli';
      }
    }
    throwIfCancelled(signal);
    // llama-cli is a chat program: it prints the template and waits for a
    // second turn. llama-completion is the plain one-shot program.
    const cli = this.engines.translate.path;
    const completion = join(dirname(cli), process.platform === 'win32' ? 'llama-completion.exe' : 'llama-completion');
    const program = existsSync(completion) ? completion : cli;
    const args = [
      '-m',
      this.modelFile('translate'),
      '-p',
      effectivePrompt,
      '-n',
      '128',
      '--temp',
      '0',
      '--no-display-prompt',
      '--no-warmup',
      '-t',
      String(this.threads),
    ];
    if (program === cli) args.push('-st');
    // New llama-completion builds start in conversation mode: they wrap the
    // raw ChatML prompt in the chat template again (the model then copies
    // the source line) and wait for a second turn. --no-conversation keeps
    // it a plain one-shot completion. Older builds reject the flag, so a
    // rejected flag is retried without it.
    let result;
    try {
      result = await this.#run(program, [...args, '--no-conversation'], null, signal);
    } catch (error) {
      if ((signal && signal.aborted) || error.code === 'cancelled') throw error;
      if (!/unknown|invalid|unrecognised|unrecognized/i.test(error.message)) throw error;
      result = await this.#run(program, args, null, signal);
    }
    throwIfCancelled(signal);
    const cleaned = cleanLlamaOutput(result.stdout, effectivePrompt);
    if (!cleaned) {
      const error = new Error('translation-empty');
      error.code = 'no-translation';
      throw error;
    }
    return cleaned;
  }

  /** piper: text -> PCM16 at 22.05 kHz or the voice rate. */
  async speak(text, { targetMs = 0, signal = null } = {}) {
    throwIfCancelled(signal);
    const chunks = speechChunks(text);
    if (!chunks.length) {
      const error = new Error('no-speech-text');
      error.code = 'no-speech';
      throw error;
    }
    const voices = await this.#voiceCandidates();
    let lastError = null;
    for (const voice of voices) {
      try {
        const pieces = [];
        let sampleRate = 22050;
        for (const chunk of chunks) {
          const piece = await this.#speakOnce(chunk, 1, signal, voice);
          if (!piece.pcm.length) throw new Error('piper-empty-audio');
          pieces.push(piece.pcm);
          sampleRate = piece.sampleRate;
        }
        const total = pieces.reduce((sum, piece) => sum + piece.length, 0);
        const pcm = new Int16Array(total);
        let offset = 0;
        for (const piece of pieces) { pcm.set(piece, offset); offset += piece.length; }
        const first = { pcm, sampleRate };
        const spokenMs = durationMs(first.pcm, first.sampleRate);
        if (!targetMs || spokenMs <= targetMs * 1.25) return first;
        const scale = Math.max(0.6, Math.min(1, Number((targetMs / spokenMs).toFixed(2))));
        if (scale >= 0.99) return first;
        try {
          const faster = [];
          for (const chunk of chunks) faster.push((await this.#speakOnce(chunk, scale, signal, voice)).pcm);
          const fastTotal = faster.reduce((sum, piece) => sum + piece.length, 0);
          const fastPcm = new Int16Array(fastTotal);
          let fastOffset = 0;
          for (const piece of faster) { fastPcm.set(piece, fastOffset); fastOffset += piece.length; }
          return { pcm: fastPcm, sampleRate };
        } catch (error) {
          if (signal && signal.aborted) throw cancelError();
          return first;
        }
      } catch (error) {
        if (signal && signal.aborted) throw cancelError();
        lastError = error;
        // A broken voice (for example fa_IR-ganji-medium on some Windows
        // installs) must not kill the whole dub: try the next installed
        // voice for this language before giving up.
      }
    }
    throw lastError || new Error('piper-failed');
  }

  /** Selected voice first, then other installed voices for the language. */
  async #voiceCandidates() {
    const selected = this.modelFile('tts');
    const candidates = [selected];
    const prefix = this.targetLang === 'en' ? 'piper-en-' : 'piper-fa-';
    const order = ['gyro', 'reza', 'ganji_adabi', 'ganji', 'lessac'];
    try {
      const entries = await fs.readdir(this.modelsDir, { withFileTypes: true });
      const found = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
        const files = await fs.readdir(join(this.modelsDir, entry.name)).catch(() => []);
        for (const file of files) {
          if (!file.endsWith('.onnx')) continue;
          const full = join(this.modelsDir, entry.name, file);
          if (full !== selected && existsSync(`${full}.json`)) found.push(full);
        }
      }
      found.sort((a, b) => {
        const rank = (path) => {
          const index = order.findIndex((name) => path.includes(name));
          return index < 0 ? order.length : index;
        };
        return rank(a) - rank(b) || a.localeCompare(b);
      });
      candidates.push(...found);
    } catch {
      // Only the selected voice is available.
    }
    return candidates;
  }

  #espeakDataDir() {
    const program = this.engines.tts && this.engines.tts.path;
    if (!program) return null;
    const libDir = dirname(program);
    const candidates = [
      join(libDir, 'espeak-ng-data'),
      join(dirname(libDir), 'espeak-ng-data'),
      join(this.modelsDir, 'bin', 'tts', 'espeak-ng-data'),
      join(this.modelsDir, 'bin', 'tts', 'piper', 'espeak-ng-data'),
      join(this.modelsDir, 'bin', 'espeak-ng-data'),
    ];
    return candidates.find((candidate) => existsSync(candidate)) || null;
  }

  async #speakOnce(text, lengthScale, signal = null, voice = null) {
    throwIfCancelled(signal);
    const voicePath = voice || this.modelFile('tts');
    const outPath = await this.#tempFile('.wav');
    const args = ['--model', voicePath, '--output_file', outPath];
    // Piper otherwise guesses the config and espeak data locations from
    // the working directory, which is how piper.exe failed on Windows
    // with fa_IR-ganji-medium even though both files were installed.
    if (existsSync(`${voicePath}.json`)) args.push('--config', `${voicePath}.json`);
    const espeakData = this.#espeakDataDir();
    if (espeakData) args.push('--espeak_data', espeakData);
    if (lengthScale && lengthScale !== 1) args.push('--length_scale', String(lengthScale));
    try {
      await this.#run(this.engines.tts.path, args, `${cleanSpeechText(text)}\n`, signal);
      throwIfCancelled(signal);
      const wav = await fs.readFile(outPath);
      return decodeWav(wav);
    } finally {
      await fs.rm(outPath, { force: true }).catch(() => {});
    }
  }

  /** Stop the warm engines; the next segment starts them fresh. */
  async recycleWarm() {
    if (!this.warm) return;
    await Promise.all(
      [this.warm.translator, this.warm.transcriber]
        .filter(Boolean)
        .map((engine) => engine.stop().catch(() => {})),
    );
  }

  /**
   * Real memory use of the warm engines in MB, or null when it cannot be read.
   * A video uses this to reload the engines only when memory really grows.
   */
  warmMemoryMb() {
    if (!this.warm) return null;
    const engines = [
      ['stt', this.warm.transcriber],
      ['translate', this.warm.translator],
    ].filter(([, engine]) => engine);
    if (!engines.length) return null;
    const out = { sttMb: null, translateMb: null, totalMb: 0 };
    let known = false;
    for (const [stage, engine] of engines) {
      const value = typeof engine.memoryMb === 'number' ? engine.memoryMb : null;
      if (value == null) continue;
      out[`${stage}Mb`] = value;
      out.totalMb += value;
      known = true;
    }
    return known ? out : null;
  }

  /** One tab-audio segment through the whole chain. */
  async processSegment(int16, { targetMs: fitMs = 0, onStage = () => {}, signal = null } = {}) {
    throwIfCancelled(signal);
    this.assertReady();
    const started = Date.now();
    const sourceMs = durationMs(int16, 16000);
    onStage('stt');
    const sourceText = await this.transcribe(int16, { signal });
    throwIfCancelled(signal);
    const afterStt = Date.now();
    onStage('translate');
    const translated = await this.translate(sourceText, { signal });
    throwIfCancelled(signal);
    // Persian is normalised after translation, before the voice reads it.
    const targetText = this.targetLang === 'fa' ? normalizePersian(translated) : translated;
    const afterTranslate = Date.now();
    onStage('tts');
    const audio = await this.speak(targetText, { targetMs: fitMs || sourceMs, signal });
    throwIfCancelled(signal);
    this.history.push({ sourceText, targetText });
    if (this.history.length > 4) this.history.shift();
    const targetMs = durationMs(audio.pcm, audio.sampleRate);
    return {
      sourceText,
      targetText,
      pcm: audio.pcm,
      sampleRate: audio.sampleRate,
      sourceMs,
      targetMs,
      paths: { ...this.paths },
      warmError: this.warmError,
      timings: {
        sttMs: afterStt - started,
        translateMs: afterTranslate - afterStt,
        ttsMs: Date.now() - afterTranslate,
        totalMs: Date.now() - started,
      },
    };
  }

  #run(file, args, stdinText = null, signal = null) {
    // whisper.cpp, llama.cpp and piper ship their own shared libraries next to
    // the program. Linux and macOS do not look there by default.
    const libDir = dirname(file);
    const env = { ...process.env };
    // piper needs the espeak data that ships inside its archive.
    for (const candidate of [join(libDir, 'espeak-ng-data'), join(dirname(libDir), 'espeak-ng-data')]) {
      if (existsSync(candidate)) { env.ESPEAK_DATA_PATH = candidate; break; }
    }
    if (process.platform === 'linux') {
      env.LD_LIBRARY_PATH = [libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    } else if (process.platform === 'darwin') {
      env.DYLD_LIBRARY_PATH = [libDir, process.env.DYLD_LIBRARY_PATH].filter(Boolean).join(':');
    }
    throwIfCancelled(signal);
    return new Promise((resolve, reject) => {
      let child = null;
      // A cancelled job kills the running engine at once, so a long whisper or
      // llama pass does not keep the whole job alive.
      const onAbort = () => {
        if (!child) return;
        try {
          child.kill('SIGTERM');
        } catch {
          // already gone
        }
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // already gone
          }
        }, 1500);
        if (typeof timer.unref === 'function') timer.unref();
      };
      child = execFile(
        file,
        args,
        { timeout: CLI_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', env, cwd: libDir },
        (error, stdout, stderr) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          if (signal && signal.aborted) {
            reject(cancelError());
            return;
          }
          if (error) {
            const wrapped = new Error(`${error.message}${stderr ? `: ${String(stderr).slice(-300)}` : ''}`);
            wrapped.code = 'engine-failed';
            reject(wrapped);
            return;
          }
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        },
      );
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      }
      if (child.stdin) {
        // Close stdin even without text: llama-completion waits for EOF.
        child.stdin.end(stdinText === null ? undefined : stdinText);
      }
    });
  }
}

/** Quick readiness probe used by the server and the extension. */
export async function probePipeline({ engines, models, modelsDir }) {
  const pipeline = new LocalPipeline({ engines, models, modelsDir });
  const missing = pipeline.missingParts();
  const present = [];
  for (const stage of ['stt', 'translate', 'tts']) {
    const model = models[stage];
    const path = modelPath(modelsDir, model);
    if (!model || !path) continue;
    const paths = [path, ...modelExtraPaths(modelsDir, model)];
    let exists = true;
    for (const filePath of paths) {
      const ok = await fs
        .stat(filePath)
        .then((stat) => stat.size > 0)
        .catch(() => false);
      if (!ok) exists = false;
    }
    if (exists) present.push(stage);
    else missing.push(`${stage}-file`);
  }
  return { ready: missing.length === 0, missing, present };
}

export async function engineVersion(engines) {
  const text = await runCommand(engines.ffmpeg ? engines.ffmpeg.path : 'ffmpeg', ['-version']);
  return text ? text.split('\n')[0].slice(0, 80) : null;
}
