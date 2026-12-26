/**
 * Provider: Gemini Live conversational model used as an interpreter.
 * This is not a dedicated translation model: the translation behaviour comes
 * from a strict system instruction. It is offered as a fallback for keys that
 * cannot use the Live Translate models.
 */
import { DEFAULT_MODELS, PROVIDER_IDS } from '../core/constants.js';
import { interpreterInstruction } from '../translation/prompt.js';
import { LiveProviderSession } from './base.js';

export const descriptor = {
  id: PROVIDER_IDS.LIVE_CONVERSATIONAL,
  kind: 'realtime',
  labelEn: 'Gemini Live (interpreter prompt, fallback)',
  labelFa: 'جمینی لایو (حالت مترجم، جایگزین)',
  defaultModel: DEFAULT_MODELS[PROVIDER_IDS.LIVE_CONVERSATIONAL],
  suggestedModels: [
    'gemini-live-2.5-flash-native-audio',
    'gemini-2.5-flash-native-audio-preview-09-2025',
    'gemini-3.8-live',
  ],
  supportsVoice: true,
  supportsGlossary: true,
  noteFa: 'مدل گفت‌وگو با دستور مترجم. ممکن است گاهی توضیح اضافه بدهد.',
};

export class LiveConversationalSession extends LiveProviderSession {
  buildSetup(extra = {}) {
    const settings = this.settings;
    const setup = {
      model: `models/${this.model}`,
      systemInstruction: { parts: [{ text: interpreterInstruction(settings) }] },
      generationConfig: {
        responseModalities: ['AUDIO'],
        temperature: 0.3,
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };

    if (!extra.relaxed) {
      setup.realtimeInputConfig = {
        automaticActivityDetection: {
          disabled: false,
          silenceDurationMs: settings.advanced.vadSilenceMs,
          prefixPaddingMs: 100,
        },
      };
    }
    // Always request resumption: the handle only comes back when asked for.
    setup.sessionResumption = extra.sessionHandle ? { handle: extra.sessionHandle } : {};

    if (settings.audio.voiceName) {
      setup.generationConfig.speechConfig = {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: settings.audio.voiceName } },
      };
    }
    if (settings.advanced.contextCompression) {
      setup.contextWindowCompression = { slidingWindow: { targetTokens: 16000 } };
    }
    return setup;
  }

  handleServerContent(content) {
    if (content.inputTranscription && typeof content.inputTranscription.text === 'string') {
      const { text, changed } = this.buffers.source.push(content.inputTranscription.text);
      if (changed) this.cb.onSubtitle({ stream: 'source', text, final: false });
    }
    if (content.outputTranscription && typeof content.outputTranscription.text === 'string') {
      const { text, changed } = this.buffers.target.push(content.outputTranscription.text);
      if (changed) this.cb.onSubtitle({ stream: 'target', text, final: false });
    }
    if (content.turnComplete) {
      if (this.buffers.source.text) {
        this.cb.onSubtitle({ stream: 'source', text: this.buffers.source.text, final: true });
        this.buffers.source.reset();
      }
      if (this.buffers.target.text) {
        this.cb.onSubtitle({ stream: 'target', text: this.buffers.target.text, final: true });
        this.buffers.target.reset();
      }
    }
  }
}

export function createSession(options) {
  return new LiveConversationalSession(options);
}
