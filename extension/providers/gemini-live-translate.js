/**
 * Provider: Gemini Live Translate (real speech-to-speech translation).
 * Docs: gemini-3.5-live-translate-preview / gemini-4-live-translate.
 * Real-time only: audio in, translated audio out, transcripts optional.
 */
import { DEFAULT_MODELS, PROVIDER_IDS } from '../core/constants.js';
import { liveTranslateInstruction } from '../translation/prompt.js';
import { LiveProviderSession } from './base.js';

export const descriptor = {
  id: PROVIDER_IDS.LIVE_TRANSLATE,
  kind: 'realtime',
  labelEn: 'Gemini Live Translate (speech to speech)',
  labelFa: 'جمینی ترجمه زنده (گفتار به گفتار)',
  defaultModel: DEFAULT_MODELS[PROVIDER_IDS.LIVE_TRANSLATE],
  suggestedModels: ['gemini-4-live-translate', 'gemini-3.5-live-translate-preview'],
  supportsVoice: true,
  supportsGlossary: true,
  noteFa: 'سریع‌ترین مسیر: صدا مستقیم به مدل ترجمه زنده می‌رود.',
};

export class LiveTranslateSession extends LiveProviderSession {
  buildSetup(extra = {}) {
    const settings = this.settings;
    const setup = {
      model: `models/${this.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        translationConfig: {
          targetLanguageCode: settings.session.targetLang,
          echoTargetLanguage: Boolean(settings.session.echoTargetLanguage),
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };

    // Turn detection tuned for dubbing: the server default waits longer before
    // it closes a turn, which is heard as a late translation. `relaxed` drops
    // the field for a model that refuses it (the base class retries once).
    if (!extra.relaxed) {
      setup.realtimeInputConfig = {
        automaticActivityDetection: {
          disabled: false,
          silenceDurationMs: settings.advanced.vadSilenceMs,
          prefixPaddingMs: 100,
        },
      };
    }

    // Always ask for resumption, so the server sends handles and a dropped
    // socket can continue the same conversation instead of starting cold.
    setup.sessionResumption = extra.sessionHandle ? { handle: extra.sessionHandle } : {};

    if (settings.audio.voiceName) {
      setup.generationConfig.speechConfig = {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: settings.audio.voiceName } },
      };
    }

    if (settings.session.systemInstruction) {
      setup.systemInstruction = { parts: [{ text: liveTranslateInstruction(settings) }] };
    }

    if (settings.advanced.contextCompression) {
      setup.contextWindowCompression = {
        slidingWindow: { targetTokens: 20000 },
      };
    }
    return setup;
  }

  handleServerContent(content) {
    const source = content.inputTranscription;
    if (source && typeof source.text === 'string') {
      const { text, changed } = this.buffers.source.push(source.text);
      if (changed) this.cb.onSubtitle({ stream: 'source', text, final: false });
    }
    const target = content.outputTranscription;
    if (target && typeof target.text === 'string') {
      const { text, changed } = this.buffers.target.push(target.text);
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
  return new LiveTranslateSession(options);
}
