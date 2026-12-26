/**
 * UI-preview mock of the extension messaging API.
 * It is injected only into the preview pages; it is not part of the extension.
 */
import { PREVIEW_ENGINE } from './engine-fixture.js';

(() => {
  const settings = {
    schema: 1,
    ui: { lang: 'fa' },
    session: {
      providerId: 'gemini-live-translate',
      model: 'gemini-3.5-live-translate-preview',
      sourceLang: 'auto',
      targetLang: 'fa',
      echoTargetLanguage: false,
      systemInstruction: '',
      autoStopOnTabClose: true,
    },
    engine: {
      mode: 'online',
      profile: 'balanced',
      stages: { stt: 'local', translate: 'online', tts: 'local' },
      runtimeUrl: 'http://127.0.0.1:8747',
      runtimeToken: '0123456789abcdef0123456789abcdef01234567',
      allowOnlineFallback: false,
      localModels: { stt: null, translate: null, tts: null },
    },
    keys: {
      activeKeyId: 'key_1',
      autoSelect: true,
      maxAttempts: 3,
      cooldownMs: 60000,
      rateLimitPerMinute: 0,
      minIntervalMs: 1200,
    },
    audio: {
      mode: 'both',
      keepBackground: true,
      originalVolume: 0.15,
      dubVolume: 1,
      jitterBufferMs: 220,
      playbackRate: 1,
      skipSilence: true,
      silenceThreshold: 0.0035,
      voiceName: '',
    },
    subtitles: {
      enabled: true,
      mode: 'both',
      fontSize: 18,
      color: '#e9eef7',
      translatedColor: '#ffb27a',
      background: 'rgba(9, 11, 15, 0.74)',
      position: 'bottom',
      offset: 8,
      maxLines: 2,
      uiLang: 'fa',
    },
    advanced: {
      chunkMs: 100,
      contextCompression: true,
      logLevel: 'info',
      maxSessionMinutes: 0,
      ttsModel: 'gemini-2.5-flash-preview-tts',
      openaiBaseUrl: 'https://api.openai.com/v1',
      openaiChatModel: 'gpt-4o-mini',
      openaiSttModel: 'whisper-1',
      openaiTtsModel: 'gpt-4o-mini-tts',
      openaiTtsVoice: 'alloy',
    },
  };

  const runtime = {
    state: 'live',
    tabId: 1,
    tabTitle: 'live press briefing',
    tabUrl: 'https://example.com/live',
    startedAt: Date.now() - 96000,
    endedAt: null,
    providerId: 'gemini-live-translate',
    keyId: 'key_1',
    keyName: 'کلید اصلی',
    model: 'gemini-3.5-live-translate-preview',
    message: 'live',
    error: null,
    stats: { sentBytes: 208000, recvBytes: 340000, reconnects: 0, lines: 12 },
    usage: { inputTokens: 5400, outputTokens: 2100, totalTokens: 7500 },
    level: 0.18,
    subtitle: {
      source: 'Welcome to this live press briefing.',
      target: 'به این نشست خبری زنده خوش آمدید.',
      final: false,
      layout: settings.subtitles,
    },
  };

  const keys = [
    {
      id: 'key_1',
      name: 'کلید اصلی',
      providerId: 'gemini-live-translate',
      model: 'gemini-3.5-live-translate-preview',
      enabled: true,
      hint: 'AIza…9f2c',
      createdAt: Date.now() - 86400000,
      updatedAt: Date.now(),
      lastUsedAt: Date.now() - 96000,
      failures: 0,
      successes: 7,
      cooldownUntil: 0,
      health: { state: 'ok', message: '', checkedAt: Date.now() },
      usage: { requests: 7, minutes: 42.5, updatedAt: Date.now() },
    },
    {
      id: 'key_2',
      name: 'کلید دوم',
      providerId: 'gemini-live-translate',
      model: 'gemini-4-live-translate',
      enabled: true,
      hint: 'AIza…5511',
      createdAt: Date.now() - 43200000,
      updatedAt: Date.now(),
      lastUsedAt: 0,
      failures: 2,
      successes: 1,
      cooldownUntil: 0,
      health: { state: 'quota', message: 'quota exceeded for the day', checkedAt: Date.now() },
      usage: { requests: 3, minutes: 12, updatedAt: Date.now() },
    },
  ];

  const history = [
    {
      id: 'h1',
      startedAt: Date.now() - 3600000,
      endedAt: Date.now() - 2400000,
      minutes: 20,
      tabTitle: 'Conference keynote',
      tabUrl: 'https://example.com/keynote',
      providerId: 'gemini-live-translate',
      keyName: 'کلید اصلی',
      model: 'gemini-3.5-live-translate-preview',
      lines: 184,
      reconnects: 1,
      reason: 'user',
    },
  ];

  const errors = [
    {
      id: 'e1',
      at: Date.now() - 600000,
      scope: 'dub:quota',
      message: 'quota exceeded for the day',
      detail: 'key=[redacted]',
    },
  ];

  const handlers = {
    'state:get': () => ({ ok: true, runtime, settings, keys }),
    'engine:status': () => ({
      ok: true,
      version: '1.0.0',
      modelsDir: PREVIEW_ENGINE.hardware.suggestions.installDir,
      engines: { stt: { available: true }, translate: { available: true }, tts: { available: true } },
      installed: {},
      ready: false,
      missing: ['stt-model', 'translate-model'],
    }),
    'engine:hardware': () => ({ ok: true, hardware: PREVIEW_ENGINE.hardware }),
    'engine:recommend': () => ({ ok: true, plans: PREVIEW_ENGINE.plans }),
    'engine:models': () => ({ ok: true, models: PREVIEW_ENGINE.models }),
    'engine:pair': () => ({ ok: false, error: 'bad-pairing-code' }),
    'engine:install': () => ({ ok: true, job: { id: 'job-1', total: 3 } }),
    'engine:job': () => ({
      ok: true,
      job: {
        id: 'job-1',
        state: 'running',
        done: 1,
        total: 3,
        current: 'whisper-large-v3-turbo',
        bytes: 420000000,
        totalBytes: 1624000000,
      },
    }),
    'engine:delete': () => ({ ok: true }),
    'settings:get': () => ({ ok: true, settings }),
    'settings:update': (payload) => {
      for (const section of Object.keys(payload.patch || {})) {
        if (settings[section]) Object.assign(settings[section], payload.patch[section]);
      }
      return { ok: true, settings };
    },
    'session:start': () => ({ ok: true, keyId: 'key_1' }),
    'session:stop': () => ({ ok: true }),
    'key:list': () => ({ ok: true, keys }),
    'key:add': (payload) => {
      const key = {
        id: `key_${keys.length + 1}`,
        name: payload.name || 'New key',
        providerId: payload.providerId,
        model: payload.model,
        enabled: true,
        hint: 'AIza…0000',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastUsedAt: 0,
        failures: 0,
        successes: 0,
        cooldownUntil: 0,
        health: { state: 'unknown', message: '', checkedAt: 0 },
        usage: { requests: 0, minutes: 0, updatedAt: 0 },
      };
      keys.push(key);
      return { ok: true, key };
    },
    'key:probe': () => ({
      ok: true,
      providerId: 'gemini-live-translate',
      model: 'gemini-3.5-live-translate-preview',
      live: true,
      models: ['gemini-3.5-live-translate-preview'],
    }),
    'key:quick-add': (payload) => {
      const key = {
        id: `key_${keys.length + 1}`,
        name: `Gemini Live ${keys.length + 1}`,
        providerId: 'gemini-live-translate',
        model: 'gemini-3.5-live-translate-preview',
        enabled: true,
        hint: 'AIza…0000',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastUsedAt: 0,
        failures: 0,
        successes: 0,
        cooldownUntil: 0,
        health: { state: 'ok', message: '', checkedAt: Date.now() },
        usage: { requests: 0, minutes: 0, updatedAt: 0 },
      };
      keys.push(key);
      settings.keys.activeKeyId = key.id;
      settings.session.providerId = key.providerId;
      settings.session.model = key.model;
      return {
        ok: true,
        key,
        providerId: key.providerId,
        model: key.model,
        live: true,
        models: [key.model],
        secret: payload.secret,
      };
    },
    'key:update': () => ({ ok: true }),
    'key:delete': () => ({ ok: true }),
    'key:test': () => ({
      ok: true,
      total: 62,
      capability: 'bidiGenerateContent',
      modelOk: true,
      models: ['gemini-4-live-translate', 'gemini-3.5-live-translate-preview'],
    }),
    'key:models': () => ({ ok: true, models: ['gemini-4-live-translate', 'gemini-3.5-live-translate-preview'] }),
    'diag:self-test': () => ({
      ok: true,
      steps: [
        { name: 'settings', ok: true, detail: 'gemini-live-translate → fa' },
        { name: 'key-selection', ok: true, detail: 'کلید اصلی (gemini-live-translate)' },
        { name: 'model-list', ok: true, detail: '62 models' },
        { name: 'model-support', ok: true, detail: 'gemini-3.5-live-translate-preview supports bidiGenerateContent' },
        { name: 'live-handshake', ok: true, detail: 'gemini-3.5-live-translate-preview: live session ready' },
      ],
    }),
    'log:list': () => ({ ok: true, errors }),
    'log:clear': () => ({ ok: true }),
    'history:list': () => ({ ok: true, sessions: history }),
    'history:clear': () => ({ ok: true }),
  };

  window.chrome = {
    runtime: {
      lastError: null,
      sendMessage(message, callback) {
        const run = () => {
          const handler = handlers[message && message.type];
          return handler ? handler(message.payload || {}) : { ok: false, error: 'no-handler' };
        };
        const result = run();
        if (typeof callback === 'function') {
          setTimeout(() => callback(result), 10);
          return undefined;
        }
        return Promise.resolve(result);
      },
      openOptionsPage() {},
      getManifest() {
        return { name: 'Sh.M LiveDub AI (UI preview)', version: '1.0.0', manifest_version: 3 };
      },
    },
    tabs: {
      query: async () => [{ id: 1, title: 'live press briefing', url: 'https://example.com/live' }],
    },
    permissions: { contains: async () => true, request: async () => true },
  };
})();
