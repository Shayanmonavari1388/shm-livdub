/**
 * Settings schema, defaults and validation.
 * Storage helpers live in storage.js so this module stays testable.
 */
import {
  PROVIDER_IDS,
  DEFAULT_MODELS,
  LIMITS,
  DEFAULT_RUNTIME_URL,
  LOCAL_MODEL,
} from './constants.js';
import { ENGINE_MODES, STAGE_OWNERS } from './engine.js';
import { isLanguageCode } from './languages.js';

export const SETTINGS_KEY = 'shm.settings';

export const DEFAULT_SETTINGS = Object.freeze({
  schema: 2,
  ui: {
    lang: 'fa',
  },
  session: {
    providerId: PROVIDER_IDS.LIVE_TRANSLATE,
    model: DEFAULT_MODELS[PROVIDER_IDS.LIVE_TRANSLATE],
    sourceLang: 'auto',
    targetLang: 'fa',
    echoTargetLanguage: false,
    systemInstruction: '',
    autoStopOnTabClose: true,
  },
  engine: {
    mode: 'online', // 'online' | 'local' | 'hybrid'
    profile: 'auto', // 'auto' | 'performance' | 'balanced' | 'quality'
    stages: { stt: 'local', translate: 'local', tts: 'local' },
    runtimeUrl: DEFAULT_RUNTIME_URL,
    runtimeToken: '',
    // Online fallback after a local failure is opt-in only.
    allowOnlineFallback: false,
    localModels: { stt: null, translate: null, tts: null },
  },
  keys: {
    activeKeyId: null,
    autoSelect: true,
    maxAttempts: 3,
    cooldownMs: 60000,
    rateLimitPerMinute: 0,
    minIntervalMs: 1200,
  },
  audio: {
    mode: 'both', // 'both' | 'dub' | 'original'
    keepBackground: true, // in 'dub' mode keep the tab audio low instead of mute
    originalVolume: 0.15,
    dubVolume: 1,
    jitterBufferMs: 100,
    playbackRate: 1,
    skipSilence: true,
    silenceThreshold: 0.0035, // RMS on -1..1 float samples
    voiceName: '',
  },
  subtitles: {
    enabled: true,
    mode: 'both', // 'source' | 'target' | 'both'
    fontSize: 18,
    color: '#ffffff',
    translatedColor: '#9fc0ff',
    background: 'rgba(9, 11, 15, 0.74)',
    position: 'bottom', // 'bottom' | 'top'
    offset: 8,
    maxLines: 2,
    uiLang: 'fa',
  },
  advanced: {
    chunkMs: 60,
    // Silence the model waits for before it closes a turn. Lower is faster
    // but can split a sentence; 300 ms is the dubbing default.
    vadSilenceMs: 300,
    contextCompression: true,
    logLevel: 'info',
    maxSessionMinutes: 0, // 0 = no local limit
    ttsModel: 'gemini-2.5-flash-preview-tts',
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiChatModel: 'gpt-4o-mini',
    openaiSttModel: 'whisper-1',
    openaiTtsModel: 'gpt-4o-mini-tts',
    openaiTtsVoice: 'alloy',
  },
});

/**
 * Version 1 shipped a 220 ms playback pre-roll and 100 ms audio chunks, which
 * made the dub start and stay late. Old stores are moved to the new values,
 * but only when they still hold the old default.
 */
function migrate(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  if ((Number(src.schema) || 1) >= 2) return src;
  const audio = { ...(src.audio || {}) };
  const advanced = { ...(src.advanced || {}) };
  const d = DEFAULT_SETTINGS;
  if (audio.jitterBufferMs !== undefined && Math.round(Number(audio.jitterBufferMs)) === 220) {
    audio.jitterBufferMs = d.audio.jitterBufferMs;
  }
  if (advanced.chunkMs !== undefined && Math.round(Number(advanced.chunkMs)) === 100) {
    advanced.chunkMs = d.advanced.chunkMs;
  }
  return { ...src, schema: 2, audio, advanced };
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pickEnum(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

function str(value, fallback, maxLength = 400) {
  if (typeof value !== 'string') return fallback;
  const s = value.trim();
  if (!s) return fallback;
  return s.slice(0, maxLength);
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** Merge any stored object with the defaults and force valid values. */
export function normalizeSettings(raw) {
  const d = DEFAULT_SETTINGS;
  const src = migrate(raw);
  const ui = src.ui || {};
  const session = src.session || {};
  const keys = src.keys || {};
  const engine = src.engine || {};
  const engineStages = engine.stages || {};
  const localModels = engine.localModels || {};
  const audio = src.audio || {};
  const subs = src.subtitles || {};
  const adv = src.advanced || {};

  const providerId = pickEnum(
    session.providerId,
    Object.values(PROVIDER_IDS),
    d.session.providerId,
  );

  return {
    schema: 2,
    ui: {
      lang: pickEnum(ui.lang, ['fa', 'en'], d.ui.lang),
    },
    session: {
      providerId,
      model: str(session.model, DEFAULT_MODELS[providerId] || d.session.model, 120),
      sourceLang:
        session.sourceLang === 'auto' || isLanguageCode(session.sourceLang)
          ? session.sourceLang
          : d.session.sourceLang,
      targetLang: isLanguageCode(session.targetLang)
        ? session.targetLang
        : d.session.targetLang,
      echoTargetLanguage: bool(session.echoTargetLanguage, d.session.echoTargetLanguage),
      systemInstruction:
        typeof session.systemInstruction === 'string'
          ? session.systemInstruction.slice(0, 2000)
          : '',
      autoStopOnTabClose: bool(session.autoStopOnTabClose, d.session.autoStopOnTabClose),
    },
    engine: {
      mode: pickEnum(engine.mode, ENGINE_MODES, d.engine.mode),
      profile: pickEnum(engine.profile, ['auto', 'performance', 'balanced', 'quality'], d.engine.profile),
      stages: {
        stt: pickEnum(engineStages.stt, STAGE_OWNERS, d.engine.stages.stt),
        translate: pickEnum(engineStages.translate, STAGE_OWNERS, d.engine.stages.translate),
        tts: pickEnum(engineStages.tts, STAGE_OWNERS, d.engine.stages.tts),
      },
      // Only a loopback address is accepted: the token is a local secret.
      runtimeUrl: /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(
        String(engine.runtimeUrl || ''),
      )
        ? String(engine.runtimeUrl).replace(/\/+$/, '')
        : d.engine.runtimeUrl,
      runtimeToken: typeof engine.runtimeToken === 'string' ? engine.runtimeToken.slice(0, 128) : '',
      allowOnlineFallback: bool(engine.allowOnlineFallback, d.engine.allowOnlineFallback),
      localModels: {
        stt: typeof localModels.stt === 'string' ? localModels.stt : null,
        translate: typeof localModels.translate === 'string' ? localModels.translate : null,
        tts: typeof localModels.tts === 'string' ? localModels.tts : null,
      },
    },
    keys: {
      activeKeyId: typeof keys.activeKeyId === 'string' ? keys.activeKeyId : null,
      autoSelect: bool(keys.autoSelect, d.keys.autoSelect),
      maxAttempts: Math.round(clamp(keys.maxAttempts, 1, LIMITS.MAX_ATTEMPTS, d.keys.maxAttempts)),
      cooldownMs: Math.round(clamp(keys.cooldownMs, 5000, 3600000, d.keys.cooldownMs)),
      rateLimitPerMinute: Math.round(clamp(keys.rateLimitPerMinute, 0, 600, 0)),
      minIntervalMs: Math.round(clamp(keys.minIntervalMs, 0, 60000, d.keys.minIntervalMs)),
    },
    audio: {
      mode: pickEnum(audio.mode, ['both', 'dub', 'original'], d.audio.mode),
      keepBackground: bool(audio.keepBackground, d.audio.keepBackground),
      originalVolume: clamp(audio.originalVolume, 0, 1, d.audio.originalVolume),
      dubVolume: clamp(audio.dubVolume, 0, 1, d.audio.dubVolume),
      jitterBufferMs: Math.round(clamp(audio.jitterBufferMs, 0, 2000, d.audio.jitterBufferMs)),
      playbackRate: clamp(audio.playbackRate, 0.7, 1.4, d.audio.playbackRate),
      skipSilence: bool(audio.skipSilence, d.audio.skipSilence),
      silenceThreshold: clamp(audio.silenceThreshold, 0, 0.2, d.audio.silenceThreshold),
      voiceName: typeof audio.voiceName === 'string' ? audio.voiceName.slice(0, 80) : '',
    },
    subtitles: {
      enabled: bool(subs.enabled, d.subtitles.enabled),
      mode: pickEnum(subs.mode, ['source', 'target', 'both'], d.subtitles.mode),
      fontSize: Math.round(clamp(subs.fontSize, 12, 40, d.subtitles.fontSize)),
      color: str(subs.color, d.subtitles.color, 40),
      translatedColor: str(subs.translatedColor, d.subtitles.translatedColor, 40),
      background: str(subs.background, d.subtitles.background, 60),
      position: pickEnum(subs.position, ['bottom', 'top'], d.subtitles.position),
      offset: Math.round(clamp(subs.offset, 0, 200, d.subtitles.offset)),
      maxLines: Math.round(clamp(subs.maxLines, 1, 4, d.subtitles.maxLines)),
      uiLang: pickEnum(subs.uiLang, ['fa', 'en'], d.subtitles.uiLang),
    },
    advanced: {
      chunkMs: Math.round(clamp(adv.chunkMs, 50, 400, d.advanced.chunkMs)),
      vadSilenceMs: Math.round(clamp(adv.vadSilenceMs, 150, 900, d.advanced.vadSilenceMs)),
      contextCompression: bool(adv.contextCompression, d.advanced.contextCompression),
      logLevel: pickEnum(adv.logLevel, ['error', 'info', 'debug'], d.advanced.logLevel),
      maxSessionMinutes: Math.round(clamp(adv.maxSessionMinutes, 0, 480, 0)),
      ttsModel: str(adv.ttsModel, d.advanced.ttsModel, 120),
      openaiBaseUrl: str(adv.openaiBaseUrl, d.advanced.openaiBaseUrl, 200),
      openaiChatModel: str(adv.openaiChatModel, d.advanced.openaiChatModel, 120),
      openaiSttModel: str(adv.openaiSttModel, d.advanced.openaiSttModel, 120),
      openaiTtsModel: str(adv.openaiTtsModel, d.advanced.openaiTtsModel, 120),
      openaiTtsVoice: str(adv.openaiTtsVoice, d.advanced.openaiTtsVoice, 60),
    },
  };
}

/** Shallow-per-section patch merge used by the options and popup pages. */
export function patchSettings(current, patch) {
  const base = normalizeSettings(current);
  if (!patch || typeof patch !== 'object') return base;
  const merged = { ...base };
  for (const section of Object.keys(patch)) {
    if (section in base && typeof base[section] === 'object') {
      merged[section] = { ...base[section], ...patch[section] };
    }
  }
  return normalizeSettings(merged);
}

export function publicSettings(settings) {
  // Defensive copy. There are no API keys in settings.
  return JSON.parse(JSON.stringify(settings));
}
