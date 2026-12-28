/**
 * Provider: local runtime cascade.
 *
 * Runs the speech, translation and voice steps on the companion runtime
 * (Sh.M LiveDub Local Runtime) on this computer. In hybrid mode any stage can
 * use the online provider instead, so the same session class covers:
 *
 *   local STT -> Gemini translation -> local TTS
 *   local STT -> local translation  -> Gemini voice
 *   all local
 *
 * This is a chunked cascade, not a real-time socket: it trades latency for
 * offline operation and low memory use.
 */
import { AUDIO, FAILURE, LOCAL_MODEL, PROVIDER_IDS, SESSION_STATE } from '../core/constants.js';
import { resolveEnginePlan } from '../core/engine.js';
import {
  RuntimeOfflineError,
  base64ToPcm,
  pairRuntimeAuto,
  pcmToBase64,
  runtimeRequest,
} from '../core/runtime-client.js';
import { extractText, generateContent, synthesizeSpeech } from '../ai/gemini-client.js';
import { glossaryClause, targetLanguageName } from '../translation/prompt.js';
import { CascadeProviderSession } from './base.js';

export const descriptor = {
  id: PROVIDER_IDS.LOCAL_CASCADE,
  kind: 'cascade',
  labelEn: 'Local runtime (offline)',
  labelFa: 'موتور محلی (آفلاین)',
  defaultModel: LOCAL_MODEL,
  suggestedModels: [LOCAL_MODEL],
  supportsVoice: true,
  supportsGlossary: true,
  noteFa: 'روی همین کامپیوتر اجرا می‌شود. نیاز به API key ندارد؛ برای حالت Hybrid کلید آنلاین هم لازم است.',
  // Picked by the AI engine mode, so it is not in the provider dropdowns.
  hidden: true,
};

const STAGE_LABEL = { stt: 'speech', translate: 'translation', tts: 'voice' };

export class LocalRuntimeSession extends CascadeProviderSession {
  /**
   * @param {{model:string, settings:object, secret:string, callbacks:object,
   *          online?:{secret:string, model:string, providerId:string}}} options
   *   secret is the local runtime token. `online` holds the online key for the
   *   stages that run online in hybrid mode.
   */
  constructor({ model, settings, secret, callbacks = {}, online = null }) {
    super({ model: model || LOCAL_MODEL, settings, secret, callbacks });
    this.plan = resolveEnginePlan(settings);
    this.online = online;
    this.stageTimes = {};
  }

  async start() {
    this.closedByUser = false;
    this.startedAt = Date.now();
    const status = await this.#status();
    if (!status.ok) {
      throw this.#fail(status.error || status.message || 'runtime-offline');
    }
    const missing = this.#missingStages(status);
    if (missing.length) {
      const error = new Error(`local-not-ready: ${missing.join(', ')}`);
      error.kind = FAILURE.CONFIG;
      this.state = SESSION_STATE.ERROR;
      this.cb.onStatus({ state: SESSION_STATE.ERROR, message: error.message });
      throw error;
    }
    this.state = SESSION_STATE.LIVE;
    this.cb.onStatus({ state: SESSION_STATE.LIVE, message: 'local-ready' });
  }

  /** Speech part of one segment. */
  async transcribeSegment(int16) {
    if (this.plan.stages.stt === 'local') {
      const answer = await runtimeRequest(
        this.settings,
        `/v1/stt?source=${encodeURIComponent(this.settings.session.sourceLang || 'auto')}`,
        {
          method: 'POST',
          raw: true,
          body: pcmToBase64(int16),
          timeoutMs: 180000,
        },
      );
      if (!answer.ok) throw this.#fail(answer.error || 'local-stt-failed');
      return String(answer.text || '').trim();
    }
    return this.#onlineTranscribe(int16);
  }

  /** Translation part of one segment. */
  async translateText(text) {
    if (this.plan.stages.translate === 'local') {
      const answer = await runtimeRequest(this.settings, '/v1/translate', {
        method: 'POST',
        body: {
          text,
          source: this.settings.session.sourceLang || 'auto',
          target: this.settings.session.targetLang || 'fa',
        },
        timeoutMs: 180000,
      });
      if (!answer.ok) throw this.#fail(answer.error || 'local-translate-failed');
      return String(answer.text || '').trim();
    }
    return this.#onlineTranslate(text);
  }

  /** One full segment: speech, text, speech. */
  async translateSegment(int16) {
    if (this.closedByUser) return;
    const started = Date.now();
    const sourceText = await this.transcribeSegment(int16);
    if (!sourceText) return;
    this.cb.onSubtitle({ stream: 'source', text: sourceText, final: false });

    const targetText = await this.translateText(sourceText);
    if (!targetText) return;
    this.cb.onSubtitle({ stream: 'target', text: targetText, final: true });

    if (this.closedByUser) return;
    this.stageTimes.lastSegmentMs = Date.now() - started;
    await this.speakSegment(targetText);
  }

  async speakSegment(text) {
    if (this.plan.stages.tts === 'local') {
      const answer = await runtimeRequest(this.settings, '/v1/tts', {
        method: 'POST',
        body: { text, target: this.settings.session.targetLang || 'fa' },
        timeoutMs: 180000,
      });
      if (!answer.ok) throw this.#fail(answer.error || 'local-tts-failed');
      const pcm = base64ToPcm(answer.pcmBase64 || '');
      if (!pcm.length) return;
      this.bytesIn += pcm.byteLength;
      this.cb.onAudio({ pcm, sampleRate: Number(answer.sampleRate) || 22050 });
      return;
    }
    await this.#onlineSpeak(text);
  }

  /* --------------------------- online stages -------------------------- */

  #onlineModel() {
    return (
      (this.online && this.online.model) ||
      this.settings.session.model ||
      'gemini-2.5-flash'
    );
  }

  #onlineSecret() {
    if (!this.online || !this.online.secret) {
      const error = new Error('online-key-missing');
      error.kind = FAILURE.CONFIG;
      throw error;
    }
    return this.online.secret;
  }

  async #onlineTranscribe(int16) {
    const response = await generateContent(this.#onlineSecret(), this.#onlineModel(), {
      contents: [
        {
          role: 'user',
          parts: [
            { inlineData: { mimeType: `audio/pcm;rate=${AUDIO.MODEL_SAMPLE_RATE}`, data: pcmToBase64(int16) } },
            { text: 'Write the speech in this audio as plain text. No notes, no translation.' },
          ],
        },
      ],
      generationConfig: { temperature: 0 },
    });
    return extractText(response).trim();
  }

  async #onlineTranslate(text) {
    const instruction = [
      'You translate live video subtitles.',
      `Write the result in ${targetLanguageName(this.settings)}.`,
      'Return only the translated sentence: no notes, no quotes, no language label.',
      'Keep names, numbers and product names unchanged.',
      glossaryClause(this.settings),
    ]
      .filter(Boolean)
      .join(' ');
    const response = await generateContent(this.#onlineSecret(), this.#onlineModel(), {
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { temperature: 0.2 },
    });
    return extractText(response).trim();
  }

  async #onlineSpeak(text) {
    const audio = await synthesizeSpeech(this.#onlineSecret(), this.settings.advanced.ttsModel, {
      text,
      voiceName: this.settings.audio.voiceName,
    });
    if (!audio || !audio.pcm) return;
    this.bytesIn += audio.pcm.byteLength;
    this.cb.onAudio({ pcm: audio.pcm, sampleRate: audio.sampleRate || AUDIO.DEFAULT_OUTPUT_RATE });
  }

  /* ----------------------------- helpers ------------------------------ */

  async #status() {
    try {
      let answer = await runtimeRequest(this.settings, '/v1/status', { timeoutMs: 5000 });
      if (answer && answer.ok === false && /unauthorised/i.test(String(answer.error))) {
        // A stale token (runtime reinstalled, new home folder) must not lock
        // offline mode out: pair again automatically and retry once.
        const paired = await pairRuntimeAuto(this.settings).catch(() => null);
        if (paired && paired.ok && paired.token) {
          this.settings = {
            ...this.settings,
            engine: { ...this.settings.engine, runtimeToken: paired.token },
          };
          answer = await runtimeRequest(this.settings, '/v1/status', { timeoutMs: 5000 });
        }
      }
      if (answer && answer.ok === false && /unauthorised/i.test(String(answer.error))) {
        const error = new Error('runtime-not-paired');
        error.kind = FAILURE.CONFIG;
        this.state = SESSION_STATE.ERROR;
        this.cb.onStatus({ state: SESSION_STATE.ERROR, message: error.message });
        throw error;
      }
      return answer;
    } catch (error) {
      const wrapped = new Error(
        error instanceof RuntimeOfflineError
          ? `local-runtime-offline: ${error.message}`
          : error.message,
      );
      wrapped.kind = FAILURE.CONFIG;
      this.state = SESSION_STATE.ERROR;
      this.cb.onStatus({ state: SESSION_STATE.ERROR, message: wrapped.message });
      throw wrapped;
    }
  }

  #missingStages(status) {
    const missing = Array.isArray(status.missing) ? status.missing : [];
    return missing.filter((part) => {
      const stage = String(part).split('-')[0];
      return this.plan.stages[stage] === 'local';
    });
  }

  #fail(message) {
    const error = new Error(String(message || 'local-failure'));
    const text = error.message;
    error.kind =
      /offline|not-ready|missing|secret|token/i.test(text) ? FAILURE.CONFIG : FAILURE.TRANSIENT;
    return error;
  }
}

export function createSession(options) {
  return new LocalRuntimeSession(options);
}

export function stageLabels() {
  return STAGE_LABEL;
}
