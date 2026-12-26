/**
 * Provider: any service with an OpenAI-compatible HTTP API.
 * Uses /audio/transcriptions, /chat/completions and /audio/speech.
 * Adapter only: this is a cascade path, not a real-time model.
 */
import { PROVIDER_IDS } from '../core/constants.js';
import { languageLabel } from '../core/languages.js';
import { CascadeProviderSession } from './base.js';

export const descriptor = {
  id: PROVIDER_IDS.OPENAI_CASCADE,
  kind: 'cascade',
  labelEn: 'OpenAI-compatible service (transcribe + translate + TTS)',
  labelFa: 'سرویس سازگار با OpenAI (تشخیص + ترجمه + گفتار)',
  defaultModel: 'whisper-1',
  suggestedModels: ['whisper-1', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe'],
  supportsVoice: true,
  supportsGlossary: false,
  noteFa: 'با هر سرویس سازگار OpenAI کار می‌کند. تأخیر بالاتر از مدل زنده است.',
};

function wavFromInt16(int16, sampleRate) {
  const bytes = new Uint8Array(44 + int16.length * 2);
  const view = new DataView(bytes.buffer);
  const writeString = (offset, text) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + int16.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, int16.length * 2, true);
  bytes.set(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength), 44);
  return bytes;
}

function baseUrl(settings) {
  const raw = settings.advanced.openaiBaseUrl || 'https://api.openai.com/v1';
  return raw.replace(/\/+$/, '');
}

function apiError(status, text) {
  const error = new Error(`HTTP ${status}: ${String(text || '').slice(0, 200)}`);
  error.httpStatus = status;
  return error;
}

export class OpenAiCompatibleSession extends CascadeProviderSession {
  async translateSegment(int16) {
    if (this.closedByUser) return;
    const controller = new AbortController();
    this.abort = controller;
    const headers = { Authorization: `Bearer ${this.secret}` };
    const base = baseUrl(this.settings);

    const form = new FormData();
    const wav = wavFromInt16(int16, 16000);
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'segment.wav');
    form.append('model', this.model || this.settings.advanced.openaiSttModel);
    if (this.settings.session.sourceLang !== 'auto') {
      form.append('language', this.settings.session.sourceLang);
    }

    const sttResponse = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST',
      headers,
      body: form,
      signal: controller.signal,
    });
    if (!sttResponse.ok) throw apiError(sttResponse.status, await sttResponse.text());
    const sttJson = await sttResponse.json();
    const sourceText = String(sttJson.text || '').trim();
    if (!sourceText) return;
    this.cb.onSubtitle({ stream: 'source', text: sourceText, final: true });

    const target = languageLabel(this.settings.session.targetLang, 'en');
    const chatResponse = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.settings.advanced.openaiChatModel,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: `Translate the user text into ${target}. Return only the translation.`,
          },
          { role: 'user', content: sourceText },
        ],
      }),
      signal: controller.signal,
    });
    if (!chatResponse.ok) throw apiError(chatResponse.status, await chatResponse.text());
    const chatJson = await chatResponse.json();
    const targetText = String(
      (chatJson.choices && chatJson.choices[0] && chatJson.choices[0].message
        ? chatJson.choices[0].message.content
        : '') || '',
    ).trim();
    if (!targetText) return;
    this.cb.onSubtitle({ stream: 'target', text: targetText, final: true });
    if (this.settings.audio.mode === 'original' || this.closedByUser) return;

    const speechResponse = await fetch(`${base}/audio/speech`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.settings.advanced.openaiTtsModel,
        voice: this.settings.advanced.openaiTtsVoice,
        input: targetText,
        response_format: 'pcm',
      }),
      signal: controller.signal,
    });
    if (!speechResponse.ok) {
      const text = await speechResponse.text();
      throw apiError(speechResponse.status, text);
    }
    const buffer = await speechResponse.arrayBuffer();
    this.bytesIn += buffer.byteLength;
    this.cb.onAudio({
      pcm: new Int16Array(buffer, 0, Math.floor(buffer.byteLength / 2)),
      sampleRate: 24000,
    });
    this.cb.onUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  }
}

export function createSession(options) {
  return new OpenAiCompatibleSession(options);
}
