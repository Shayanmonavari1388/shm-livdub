/**
 * Online mode for video dubbing.
 *
 * The runtime expects an OpenAI-compatible HTTP service:
 *   POST {baseUrl}/audio/transcriptions   speech -> text
 *   POST {baseUrl}/chat/completions       translation
 *   POST {baseUrl}/audio/speech           text -> speech
 *   GET  {baseUrl}/models                 connection test
 *
 * The key and the address stay in <home>/online.json with mode 0600 and are
 * never written to a log. A missing setting is reported, never guessed.
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeWav, decodeWav, durationMs } from './audio.js';
import { normalizePersian, cleanLlamaOutput } from './pipeline.js';
import { convertToWav } from './video.js';
import { cancelError, combineSignals, throwIfCancelled } from './cancel.js';

const TEXT_FIELDS = ['sttModel', 'chatModel', 'ttsModel', 'voice'];
const REQUIRED_FIELDS = ['baseUrl', 'apiKey', 'sttModel', 'chatModel', 'ttsModel'];

function onlineConfigPath(home) {
  return join(home, 'online.json');
}

export function normalizeBaseUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch {
    const error = new Error('bad-base-url');
    error.code = 'bad-base-url';
    throw error;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    const error = new Error('bad-base-url');
    error.code = 'bad-base-url';
    throw error;
  }
  return url.toString().replace(/\/+$/, '');
}

export async function readOnlineConfig(home) {
  const empty = { baseUrl: '', apiKey: '', sttModel: '', chatModel: '', ttsModel: '', voice: 'alloy' };
  try {
    const raw = JSON.parse(await fs.readFile(onlineConfigPath(home), 'utf8'));
    const config = { ...empty };
    for (const key of ['baseUrl', 'apiKey', ...TEXT_FIELDS]) {
      if (typeof raw[key] === 'string') config[key] = raw[key];
    }
    if (!config.voice) config.voice = 'alloy';
    return config;
  } catch {
    return empty;
  }
}

/**
 * Merge a patch into the saved config. An empty apiKey keeps the saved key,
 * so a user can change the model without typing the key again.
 */
export async function writeOnlineConfig(home, patch = {}) {
  const current = await readOnlineConfig(home);
  const next = { ...current };
  if (patch.baseUrl !== undefined) {
    next.baseUrl = String(patch.baseUrl || '').trim() ? normalizeBaseUrl(patch.baseUrl) : '';
  }
  if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) next.apiKey = patch.apiKey.trim();
  if (patch.clearKey) next.apiKey = '';
  for (const key of TEXT_FIELDS) {
    if (patch[key] !== undefined) next[key] = String(patch[key] || '').trim();
  }
  if (!next.voice) next.voice = 'alloy';
  await fs.mkdir(home, { recursive: true });
  const file = onlineConfigPath(home);
  await fs.writeFile(file, JSON.stringify(next, null, 2), { mode: 0o600 });
  await fs.chmod(file, 0o600).catch(() => {});
  return next;
}

/** Missing settings; `fields` narrows the check for a partial operation. */
export function missingOnlineParts(config, fields = REQUIRED_FIELDS) {
  return fields.filter((field) => !config || !config[field]);
}

/** Safe form of the config for the panel: the key is masked, never sent in full. */
export function onlineSummary(config) {
  const key = (config && config.apiKey) || '';
  return {
    baseUrl: (config && config.baseUrl) || '',
    sttModel: (config && config.sttModel) || '',
    chatModel: (config && config.chatModel) || '',
    ttsModel: (config && config.ttsModel) || '',
    voice: (config && config.voice) || 'alloy',
    hasKey: Boolean(key),
    keyHint: key ? `${key.slice(0, 4)}…${key.slice(-4)}` : '',
    configured: missingOnlineParts(config).length === 0,
  };
}

/** Inspect the service model list to prove the address and the key work. */
export async function testOnlineConnection(config, { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const missing = missingOnlineParts(config, ['baseUrl', 'apiKey']);
  if (missing.length) {
    const error = new Error(`online-config-missing: ${missing.join(', ')}`);
    error.code = 'online-config-missing';
    error.missing = missing;
    throw error;
  }
  const response = await fetchImpl(`${config.baseUrl}/models`, {
    headers: { authorization: `Bearer ${config.apiKey}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const error = new Error(`online-test-failed:${response.status}${text ? ` ${text.slice(0, 160)}` : ''}`);
    error.code = 'online-test-failed';
    error.status = response.status;
    throw error;
  }
  let data = null;
  try {
    data = await response.json();
  } catch {
    // A wrong address can answer 200 with an HTML page; that is not a model list.
  }
  const list = Array.isArray(data) ? data : data && Array.isArray(data.data) ? data.data : null;
  if (!list) {
    const error = new Error('online-test-failed:unexpected-response (address must point to the API root, usually ending in /v1)');
    error.code = 'online-test-failed';
    throw error;
  }
  const models = list.map((item) => (typeof item === 'string' ? item : item && item.id)).filter(Boolean);
  return { ok: true, models: models.length };
}

/** Decode a TTS answer: WAV directly, other formats through ffmpeg. */
async function decodeSpeechAudio(buffer, { ffmpegPath = null, sampleRate = 22050, signal = null } = {}) {
  throwIfCancelled(signal);
  try {
    return decodeWav(buffer);
  } catch (error) {
    if (signal && signal.aborted) throw cancelError();
    if (!ffmpegPath) throw error;
    const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-online-'));
    try {
      const input = join(dir, 'speech.bin');
      const output = join(dir, 'speech.wav');
      await fs.writeFile(input, buffer);
      try {
        await convertToWav(ffmpegPath, input, output, sampleRate, { signal });
      } catch (convertError) {
        if (signal && signal.aborted) throw cancelError();
        throw convertError;
      }
      return decodeWav(await fs.readFile(output));
    } finally {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export class OnlinePipeline {
  constructor(config, { sourceLang = 'auto', targetLang = 'fa', timeoutMs = 180000, fetchImpl = globalThis.fetch, ffmpegPath = null } = {}) {
    this.config = config;
    this.sourceLang = sourceLang;
    this.targetLang = targetLang;
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
    this.ffmpegPath = ffmpegPath;
    this.history = [];
    this.paths = { stt: 'online', translate: 'online', tts: 'online' };
  }

  #headers(extra = {}) {
    return { authorization: `Bearer ${this.config.apiKey}`, ...extra };
  }

  async #fail(response, step) {
    const text = await response.text().catch(() => '');
    const error = new Error(`${step}-failed:${response.status}${text ? ` ${text.slice(0, 200)}` : ''}`);
    error.code = `${step}-failed`;
    error.status = response.status;
    return error;
  }

  /** One request that stops at once when the job is cancelled. */
  async #post(url, options, signal) {
    throwIfCancelled(signal);
    try {
      return await this.fetchImpl(url, { ...options, signal: combineSignals(signal, this.timeoutMs) });
    } catch (error) {
      if (signal && signal.aborted) throw cancelError();
      throw error;
    }
  }

  async transcribe(int16, { signal = null } = {}) {
    throwIfCancelled(signal);
    const wav = encodeWav(int16, 16000);
    const form = new FormData();
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav');
    form.append('model', this.config.sttModel);
    if (this.sourceLang && this.sourceLang !== 'auto') form.append('language', this.sourceLang);
    const response = await this.#post(
      `${this.config.baseUrl}/audio/transcriptions`,
      { method: 'POST', headers: this.#headers(), body: form },
      signal,
    );
    if (!response.ok) throw await this.#fail(response, 'stt');
    const data = await response.json().catch(() => ({}));
    throwIfCancelled(signal);
    const text = String(data.text || '').trim();
    if (!text) {
      const error = new Error('speech-not-recognised');
      error.code = 'no-speech';
      throw error;
    }
    return text;
  }

  translatePrompt(maxWords) {
    const target = this.targetLang === 'fa' ? 'Persian (Farsi)' : this.targetLang;
    const source = this.sourceLang === 'auto' ? 'the source language' : this.sourceLang;
    const lines = [
      `You dub video into ${target}. Translate one spoken line from ${source} to ${target}.`,
      `Write natural spoken ${target}, the way a voice actor says it, not a literal translation.`,
      `Translate every word into ${target}. Only names, numbers and brands stay as they are.`,
      'Keep the meaning and the tone.',
      'Return the translation only: one line, no notes, no quotes, no explanation.',
    ];
    if (this.targetLang === 'fa') {
      lines.push('Write Persian in Persian letters (ابجد). Never write Persian words in Latin letters.');
    }
    if (maxWords) lines.push(`Use at most ${maxWords} words so the voice fits the same time.`);
    if (this.history.length) {
      lines.push('Earlier lines, for continuity only. Do not translate them:');
      for (const item of this.history.slice(-2)) {
        if (item.sourceText && item.targetText) lines.push(`  ${item.sourceText} => ${item.targetText}`);
      }
    }
    return lines.join('\n');
  }

  async translate(text, { signal = null } = {}) {
    throwIfCancelled(signal);
    const words = String(text).split(/\s+/).filter(Boolean).length;
    const maxWords = Math.max(5, Math.round(words * 1.15) + 1);
    const messages = [
      { role: 'system', content: this.translatePrompt(maxWords) },
      { role: 'user', content: text },
    ];
    const response = await this.#post(
      `${this.config.baseUrl}/chat/completions`,
      {
        method: 'POST',
        headers: this.#headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          model: this.config.chatModel,
          temperature: 0,
          messages,
        }),
      },
      signal,
    );
    if (!response.ok) throw await this.#fail(response, 'translate');
    const data = await response.json().catch(() => ({}));
    throwIfCancelled(signal);
    const raw =
      data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const cleaned = cleanLlamaOutput(raw || '', '');
    if (!cleaned) {
      const error = new Error('translation-empty');
      error.code = 'no-translation';
      throw error;
    }
    return cleaned;
  }

  async speak(text, { signal = null } = {}) {
    throwIfCancelled(signal);
    const response = await this.#post(
      `${this.config.baseUrl}/audio/speech`,
      {
        method: 'POST',
        headers: this.#headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          model: this.config.ttsModel,
          voice: this.config.voice || 'alloy',
          input: text,
          response_format: 'wav',
        }),
      },
      signal,
    );
    if (!response.ok) throw await this.#fail(response, 'tts');
    let buffer;
    try {
      buffer = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (signal && signal.aborted) throw cancelError();
      throw error;
    }
    throwIfCancelled(signal);
    if (!buffer.length) {
      const error = new Error('tts-empty');
      error.code = 'tts-failed';
      throw error;
    }
    return decodeSpeechAudio(buffer, { ffmpegPath: this.ffmpegPath, signal });
  }

  async processSegment(int16, { onStage = () => {}, signal = null } = {}) {
    throwIfCancelled(signal);
    const started = Date.now();
    onStage('stt');
    const sourceText = await this.transcribe(int16, { signal });
    throwIfCancelled(signal);
    const afterStt = Date.now();
    onStage('translate');
    const translated = await this.translate(sourceText, { signal });
    throwIfCancelled(signal);
    const targetText = this.targetLang === 'fa' ? normalizePersian(translated) : translated;
    const afterTranslate = Date.now();
    onStage('tts');
    const audio = await this.speak(targetText, { signal });
    throwIfCancelled(signal);
    this.history.push({ sourceText, targetText });
    if (this.history.length > 4) this.history.shift();
    return {
      sourceText,
      targetText,
      pcm: audio.pcm,
      sampleRate: audio.sampleRate,
      sourceMs: durationMs(int16, 16000),
      targetMs: durationMs(audio.pcm, audio.sampleRate),
      paths: { ...this.paths },
      timings: {
        sttMs: afterStt - started,
        translateMs: afterTranslate - afterStt,
        ttsMs: Date.now() - afterTranslate,
        totalMs: Date.now() - started,
      },
    };
  }
}
