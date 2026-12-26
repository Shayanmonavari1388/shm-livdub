/**
 * Provider: Gemini REST cascade (speech -> text -> translation -> TTS).
 *
 * This is not a real-time model path. It trades latency for compatibility:
 * it works with plain generateContent models and can also power subtitles-only
 * use. Audio is translated in voice segments, not continuously.
 */
import { FAILURE, PROVIDER_IDS, DEFAULT_MODELS } from '../core/constants.js';
import { cascadeInstruction } from '../translation/prompt.js';
import { generateContent, extractText, synthesizeSpeech } from '../ai/gemini-client.js';
import { base64ToInt16, int16ToBase64 } from '../utils/audio-utils.js';
import { CascadeProviderSession } from './base.js';

export const descriptor = {
  id: PROVIDER_IDS.GEMINI_CASCADE,
  kind: 'cascade',
  labelEn: 'Gemini REST cascade (higher latency)',
  labelFa: 'زنجیره REST جمینی (تأخیر بیشتر)',
  defaultModel: DEFAULT_MODELS[PROVIDER_IDS.GEMINI_CASCADE],
  suggestedModels: ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-2.5-pro'],
  supportsVoice: true,
  supportsGlossary: true,
  noteFa: 'مناسب وقتی مدل زنده در دسترس نیست. هر جمله جدا پردازش می‌شود.',
};

function parseJsonText(text) {
  const trimmed = String(text || '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    return { source: String(parsed.source || ''), target: String(parsed.target || '') };
  } catch {
    return null;
  }
}

export class GeminiCascadeSession extends CascadeProviderSession {
  async translateSegment(int16) {
    if (this.closedByUser) return;
    const controller = new AbortController();
    this.abort = controller;
    const pcmBase64 = int16ToBase64(int16);

    const response = await generateContent(
      this.secret,
      this.model,
      {
        systemInstruction: { parts: [{ text: cascadeInstruction(this.settings) }] },
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: 'audio/pcm;rate=16000', data: pcmBase64 } },
              { text: 'Transcribe and translate this audio.' },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 1024,
          responseMimeType: 'application/json',
        },
      },
      { signal: controller.signal },
    );

    const parsed = parseJsonText(extractText(response)) || {
      source: '',
      target: extractText(response),
    };
    if (parsed.source) {
      this.cb.onSubtitle({ stream: 'source', text: parsed.source, final: true });
    }
    if (!parsed.target) return;
    this.cb.onSubtitle({ stream: 'target', text: parsed.target, final: true });

    if (this.settings.audio.mode === 'original') return;
    if (this.closedByUser) return;

    try {
      const audio = await synthesizeSpeech(
        this.secret,
        this.settings.advanced.ttsModel,
        {
          text: parsed.target,
          voiceName: this.settings.audio.voiceName || 'Kore',
        },
        { signal: controller.signal },
      );
      this.bytesIn += audio.data.length;
      this.cb.onAudio({ pcm: base64ToInt16(audio.data), sampleRate: audio.sampleRate });
      this.cb.onUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    } catch (error) {
      // Missing TTS model must not stop subtitles.
      this.cb.onError({
        kind: error.httpStatus ? FAILURE.UNKNOWN : FAILURE.TRANSIENT,
        message: `tts: ${error.message}`,
        fatal: false,
      });
    }
  }
}

export function createSession(options) {
  return new GeminiCascadeSession(options);
}
