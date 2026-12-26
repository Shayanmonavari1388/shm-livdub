/**
 * Shared constants. No secrets and no keys live in this file.
 */

export const EXT_NAME = 'Sh.M LiveDub AI';
export const SCHEMA_VERSION = 1;

export const GEMINI_REST_BASE = 'https://generativelanguage.googleapis.com';
export const GEMINI_API_VERSION = 'v1beta';
export const GEMINI_WS_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const PROVIDER_IDS = {
  LOCAL_CASCADE: 'local-runtime',
  LIVE_TRANSLATE: 'gemini-live-translate',
  LIVE_CONVERSATIONAL: 'gemini-live-conversational',
  GEMINI_CASCADE: 'gemini-cascade',
  OPENAI_CASCADE: 'openai-compatible-cascade',
};

/**
 * Default model ids. They are only defaults: every key stores its own model
 * name and the options page validates it against the provider model list.
 */
/** The local runtime is one pipeline, not a model name. */
export const LOCAL_MODEL = 'local-pipeline';
export const LOCAL_RUNTIME_HOST = 'com.shm.livdub_runtime';
export const DEFAULT_RUNTIME_URL = 'http://127.0.0.1:8747';

export const DEFAULT_MODELS = {
  [PROVIDER_IDS.LIVE_TRANSLATE]: 'gemini-3.5-live-translate-preview',
  [PROVIDER_IDS.LIVE_CONVERSATIONAL]: 'gemini-2.5-flash-native-audio-preview-09-2025',
  [PROVIDER_IDS.GEMINI_CASCADE]: 'gemini-2.5-flash',
  [PROVIDER_IDS.OPENAI_CASCADE]: 'whisper-1',
};

export const CASCADE_TTS_MODELS = {
  [PROVIDER_IDS.GEMINI_CASCADE]: 'gemini-2.5-flash-preview-tts',
};

export const SESSION_STATE = {
  IDLE: 'idle',
  STARTING: 'starting',
  CONNECTING: 'connecting',
  LIVE: 'live',
  RECONNECTING: 'reconnecting',
  STOPPING: 'stopping',
  ERROR: 'error',
};

/** Failure kinds used by the key manager to decide a retry policy. */
export const FAILURE = {
  AUTH: 'auth', // key rejected: never retry this key
  QUOTA: 'quota', // out of quota: rotate key, cooldown
  RATE: 'rate', // too many requests: short cooldown
  TRANSIENT: 'transient', // network / 5xx / socket drop: retry same key
  INVALID: 'invalid', // bad request or unsupported model: do not loop
  CONFIG: 'config', // missing key, bad settings
  UNKNOWN: 'unknown',
};

export const HEALTH = {
  UNKNOWN: 'unknown',
  OK: 'ok',
  AUTH: 'auth',
  QUOTA: 'quota',
  RATE: 'rate',
  ERROR: 'error',
};

export const AUDIO = {
  MODEL_SAMPLE_RATE: 16000, // Gemini Live input: 16 bit PCM, 16 kHz, LE
  DEFAULT_OUTPUT_RATE: 24000, // Gemini Live output PCM rate
  CAPTURE_CHUNK_SAMPLES: 1600, // 100 ms at 16 kHz
  MAX_PENDING_AUDIO_MS: 2000, // audio kept while the socket reconnects
  RING_BUFFER_SECONDS: 30,
};

export const LIMITS = {
  MAX_KEYS: 20,
  MAX_ERROR_LOG: 200,
  MAX_HISTORY_ROWS: 500,
  MAX_SECRET_LENGTH: 512,
  MAX_ATTEMPTS: 4,
};

/** Messages between popup / options / content / service worker / offscreen. */
export const MSG = {
  // popup / options -> service worker
  START_SESSION: 'session:start',
  STOP_SESSION: 'session:stop',
  GET_STATE: 'state:get',
  UPDATE_SETTINGS: 'settings:update',
  GET_SETTINGS: 'settings:get',
  // service worker -> offscreen
  OFFSCREEN_START: 'offscreen:start',
  OFFSCREEN_STOP: 'offscreen:stop',
  OFFSCREEN_SETTINGS: 'offscreen:settings',
  OFFSCREEN_KEY: 'offscreen:key',
  OFFSCREEN_PING: 'offscreen:ping',
  // offscreen -> service worker
  DUB_EVENT: 'dub:event',
  REQUEST_FAILOVER: 'dub:request-failover',
  REQUEST_MODEL_FALLBACK: 'dub:request-model-fallback',
  // service worker -> content script
  SUBTITLE_EVENT: 'subtitle:event',
  CONTENT_PING: 'content:ping',
  // options -> service worker
  KEY_ADD: 'key:add',
  KEY_QUICK_ADD: 'key:quick-add',
  KEY_PROBE: 'key:probe',
  KEY_UPDATE: 'key:update',
  KEY_DELETE: 'key:delete',
  KEY_LIST: 'key:list',
  KEY_TEST: 'key:test',
  KEY_MODELS: 'key:models',
  // options -> service worker -> local runtime
  ENGINE_STATUS: 'engine:status',
  ENGINE_HARDWARE: 'engine:hardware',
  ENGINE_RECOMMEND: 'engine:recommend',
  ENGINE_MODELS: 'engine:models',
  ENGINE_INSTALL: 'engine:install',
  ENGINE_JOB: 'engine:job',
  ENGINE_DELETE: 'engine:delete',
  ENGINE_PAIR: 'engine:pair',
  ENGINE_AUTOPAIR: 'engine:autopair',
  ENGINE_SETUP: 'engine:setup',
  SELF_TEST: 'diag:self-test',
  LOG_LIST: 'log:list',
  LOG_CLEAR: 'log:clear',
  HISTORY_LIST: 'history:list',
  HISTORY_CLEAR: 'history:clear',
};

export const OFFSCREEN_PATH = 'offscreen/offscreen.html';
