/**
 * Minimal REST client for the Gemini API (generativelanguage v1beta).
 * Only the endpoints this extension needs: model list, generateContent,
 * and speech synthesis. No SDK, no external code loading.
 */
import { GEMINI_REST_BASE, GEMINI_API_VERSION } from '../core/constants.js';

function url(path, apiKey) {
  const base = `${GEMINI_REST_BASE}/${GEMINI_API_VERSION}/${path}`;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}key=${encodeURIComponent(apiKey)}`;
}

function describeError(status, body) {
  let message = `HTTP ${status}`;
  let reason = '';
  try {
    const parsed = typeof body === 'string' ? JSON.parse(body) : body;
    const err = parsed && parsed.error ? parsed.error : parsed;
    if (err && err.message) message = err.message;
    reason = (err && (err.status || err.code || '')) || '';
  } catch {
    if (typeof body === 'string') message = body.slice(0, 300) || message;
  }
  const error = new Error(message);
  error.httpStatus = status;
  error.reason = reason;
  return error;
}

async function request(path, apiKey, options = {}) {
  const response = await fetch(url(path, apiKey), {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });
  const text = await response.text();
  if (!response.ok) throw describeError(response.status, text);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

/** GET /v1beta/models — used to verify a key and the real model list. */
export async function listModels(apiKey, options = {}) {
  const models = [];
  let pageToken = '';
  for (let page = 0; page < 5; page += 1) {
    const path = `models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const data = await request(path, apiKey, options);
    if (Array.isArray(data.models)) models.push(...data.models);
    pageToken = data.nextPageToken || '';
    if (!pageToken) break;
  }
  return models.map((m) => ({
    name: String(m.name || '').replace(/^models\//, ''),
    displayName: m.displayName || '',
    methods: m.supportedGenerationMethods || [],
    inputTokenLimit: m.inputTokenLimit || 0,
    outputTokenLimit: m.outputTokenLimit || 0,
  }));
}

export function findModel(models, id) {
  const wanted = String(id || '').replace(/^models\//, '');
  return models.find((m) => m.name === wanted || m.name.startsWith(`${wanted}`)) || null;
}

export function modelSupports(model, method) {
  return Boolean(model && Array.isArray(model.methods) && model.methods.includes(method));
}

export function pickLiveModel(models, requested) {
  const direct = findModel(models, requested);
  if (direct && modelSupports(direct, 'bidiGenerateContent')) return direct;
  const candidates = models.filter((m) => modelSupports(m, 'bidiGenerateContent'));
  const preferred = [
    /live-translate/i,
    /native-audio/i,
    /-live/i,
  ];
  for (const pattern of preferred) {
    const hit = candidates.find((m) => pattern.test(m.name));
    if (hit) return hit;
  }
  return null;
}

/** POST generateContent (non-streaming). */
export async function generateContent(apiKey, model, body, options = {}) {
  return request(`models/${encodeURIComponent(model)}:generateContent`, apiKey, {
    method: 'POST',
    body,
    signal: options.signal,
  });
}

export function extractText(response) {
  const candidates = (response && response.candidates) || [];
  const parts = (candidates[0] && candidates[0].content && candidates[0].content.parts) || [];
  return parts
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

export function extractInlineAudio(response) {
  const candidates = (response && response.candidates) || [];
  const parts = (candidates[0] && candidates[0].content && candidates[0].content.parts) || [];
  for (const part of parts) {
    const data = part.inlineData || part.inline_data;
    if (data && data.data) {
      const mime = data.mimeType || data.mime_type || 'audio/pcm;rate=24000';
      const rateMatch = /rate=(\d+)/.exec(mime);
      return { data: data.data, mimeType: mime, sampleRate: rateMatch ? Number(rateMatch[1]) : 24000 };
    }
  }
  return null;
}

/**
 * One-shot speech translation used by the cascade provider.
 * The audio is sent as inline PCM (16 kHz) and the model returns text.
 */
export async function transcribeAndTranslate(apiKey, model, { pcmBase64, targetLang, sourceLang, glossary }, options = {}) {
  const instruction = [
    'You are a professional live interpreter.',
    sourceLang && sourceLang !== 'auto'
      ? `The speaker language is ${sourceLang}.`
      : 'Detect the speaker language yourself.',
    `Translate the speech into language code "${targetLang}".`,
    'Return only the translated text, no notes, no quotes, no language labels.',
    'Keep names and numbers exactly as spoken.',
    glossary ? `Glossary: ${glossary}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const body = {
    systemInstruction: { parts: [{ text: instruction }] },
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: 'audio/pcm;rate=16000', data: pcmBase64 } },
          { text: 'Translate this audio.' },
        ],
      },
    ],
    generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
  };
  const response = await generateContent(apiKey, model, body, options);
  return extractText(response);
}

/** Text to speech with a Gemini TTS model; returns PCM bytes info. */
export async function synthesizeSpeech(apiKey, model, { text, voiceName, style }, options = {}) {
  const body = {
    contents: [{ role: 'user', parts: [{ text: style ? `${style}: ${text}` : text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceName || 'Kore' } },
      },
    },
  };
  const response = await generateContent(apiKey, model, body, options);
  const audio = extractInlineAudio(response);
  if (!audio) throw new Error('tts-empty-response');
  return audio;
}
