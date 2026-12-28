/**
 * Service worker: orchestration only.
 * It captures the tab, selects keys, keeps runtime state, forwards subtitles,
 * and runs the real connection tests. Audio never passes through here.
 */
import {
  FAILURE,
  HEALTH,
  MSG,
  OFFSCREEN_PATH,
  SESSION_STATE,
} from '../core/constants.js';
import { loadSettings, saveSettings, loadRuntime, saveRuntime, getLocal } from '../core/storage.js';
import { patchSettings } from '../core/settings.js';
import { sendToTab } from '../core/messages.js';
import { listErrors, clearErrors, logError } from '../core/logger.js';
import { addSession, listSessions, clearSessions } from '../core/db.js';
import { RateLimiter } from '../api-manager/rate-limiter.js';
import { classifyFailure } from '../api-manager/errors.js';
import {
  addKey,
  deleteKey,
  getSecret,
  listKeys,
  markHealth,
  markOutcome,
  publicView,
  resolveKey,
  updateKey,
  validateSecret,
} from '../api-manager/key-manager.js';
import { autoKeyName, detectNextProvider, detectProvider } from '../api-manager/auto-key.js';
import { explainProbeFailure } from '../api-manager/key-probe.js';
import { listModels, pickLiveModel } from '../ai/gemini-client.js';
import { LiveSocket } from '../ai/live-socket.js';
import { DEFAULT_MODELS, GEMINI_WS_URL, LOCAL_MODEL, PROVIDER_IDS } from '../core/constants.js';
import { resolveEnginePlan } from '../core/engine.js';
import { pairRuntime, pairRuntimeAuto, runtimeRequest } from '../core/runtime-client.js';

const limiter = new RateLimiter({ perMinute: 0, minIntervalMs: 1200 });
let runtimeCache = null;
let creatingOffscreen = null;
let subtitleForwardFailures = 0;
// Dubbing events are handled one at a time. Two overlapping writes used to
// store an older state after a newer one, so the popup showed "connecting"
// while the session was already live.
let dubEventQueue = Promise.resolve();
// True while a start request is in flight. The offscreen document must stay
// alive long enough to answer with the real error, so finalize keeps it open.
let starting = false;

const RESTRICTED = /^(chrome|edge|about|brave|opera|vivaldi|chrome-extension|devtools|view-source):/i;

/* ------------------------------------------------------------------ */
/* Runtime state                                                      */
/* ------------------------------------------------------------------ */

async function getRuntime(force = false) {
  if (runtimeCache && !force) return runtimeCache;
  runtimeCache = await loadRuntime();
  return runtimeCache;
}

async function patchRuntime(patch, persist = true) {
  const current = await getRuntime(true);
  runtimeCache = { ...current, ...patch, stats: { ...(current.stats || {}), ...(patch.stats || {}) } };
  if (persist) await saveRuntime(runtimeCache);
  return runtimeCache;
}

function setBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text });
    chrome.action.setBadgeBackgroundColor({ color: color || '#4f7cff' });
  } catch {
    // badge is cosmetic
  }
}

/* ------------------------------------------------------------------ */
/* Offscreen document                                                 */
/* ------------------------------------------------------------------ */

async function hasOffscreen() {
  if (!chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['USER_MEDIA'],
      justification: 'Capture tab audio and play the translated audio track.',
    })
    .catch((error) => {
      if (!/single offscreen/i.test(String(error && error.message))) throw error;
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}

async function closeOffscreen() {
  try {
    if (await hasOffscreen()) await chrome.offscreen.closeDocument();
  } catch {
    // already closed
  }
}

async function callOffscreen(type, payload = {}, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await chrome.runtime.sendMessage({ type, payload });
      if (response) return response;
    } catch (error) {
      if (attempt === retries) return { ok: false, error: error.message };
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { ok: false, error: 'offscreen-no-response' };
}

/** One call to the local runtime, with its own error mapping. */
async function engineCall(path, options = {}) {
  const settings = await loadSettings();
  try {
    return await runtimeRequest(settings, path, options);
  } catch (error) {
    return { ok: false, error: error.message, code: error.code || 'engine-call-failed' };
  }
}

/* ------------------------------------------------------------------ */
/* Content script                                                     */
/* ------------------------------------------------------------------ */

async function ensureContentScript(tabId) {
  const ping = await sendToTab(tabId, MSG.CONTENT_PING);
  if (ping && ping.ok) return true;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/content-script.js'],
    });
    return true;
  } catch (error) {
    await logError('content-script', error.message);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Session lifecycle                                                  */
/* ------------------------------------------------------------------ */

async function resolveActiveTab(tabId) {
  if (Number.isInteger(tabId)) {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      return null;
    }
  }
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function startSession({ tabId } = {}) {
  let settings = await loadSettings();
  // Offline mode must work without a manual pairing step: when the plan
  // uses the local runtime and no token is saved yet, pair automatically
  // (the runtime only answers extension pages on this machine).
  if (resolveEnginePlan(settings).usesLocal && !settings.engine.runtimeToken) {
    const answer = await pairRuntimeAuto(settings).catch(() => null);
    if (answer && answer.ok && answer.token) {
      settings = await saveSettings(
        patchSettings(settings, { engine: { runtimeToken: answer.token } }),
      );
    }
  }
  const runtime = await getRuntime(true);
  if (runtime.state === SESSION_STATE.LIVE || runtime.state === SESSION_STATE.CONNECTING) {
    // A stored "connecting" state with no offscreen document is stale: the
    // browser closed the session (crash, reload, killed worker). Recover it so
    // the user is not locked out of starting again.
    if (await hasOffscreen()) return { ok: false, error: 'already-running' };
    await patchRuntime({ state: SESSION_STATE.IDLE, endedAt: Date.now(), message: 'stale' });
  }

  const tab = await resolveActiveTab(tabId);
  if (!tab || !tab.id) return { ok: false, error: 'no-tab' };
  if (RESTRICTED.test(tab.url || '')) return { ok: false, error: 'restricted-url' };

  // Which engine runs which stage: online, local or hybrid.
  const plan = resolveEnginePlan(settings);
  let resolved = null;
  if (plan.needsKey) {
    resolved = await resolveKey({
      providerId: plan.keyProviderId,
      manualKeyId: settings.keys.activeKeyId,
    });
          if (!resolved.ok) {
        const reason = resolved.reason || 'unknown';
        await patchRuntime({
          state: SESSION_STATE.IDLE,
          message: reason,
          error: reason,
        });
        return { ok: false, error: reason };
      }
  }

  // The local runtime needs no API key. A local-only plan uses a stand-in
  // record so the key logic stays untouched.
  const localKey = {
    id: 'local-runtime',
    name: 'Local runtime',
    providerId: PROVIDER_IDS.LOCAL_CASCADE,
    model: LOCAL_MODEL,
    health: { state: 'ok' },
  };
  const sessionKey = resolved
    ? {
        ...resolved.record,
        providerId: plan.providerId,
        model: plan.providerId === PROVIDER_IDS.LOCAL_CASCADE ? LOCAL_MODEL : resolved.record.model,
      }
    : localKey;
  const sessionSecret = resolved ? resolved.secret : settings.engine.runtimeToken;
  // Only a hybrid plan needs both: the local token is in settings, the online
  // key travels beside it for the online stages.
  const online = resolved && plan.usesLocal && plan.usesOnline
    ? {
        secret: resolved.secret,
        model: resolved.record.model,
        providerId: resolved.record.providerId,
      }
    : null;

  if (resolved) {
    const gate = limiter.check(resolved.record.id);
    if (!gate.allowed) {
      return { ok: false, error: 'rate-limited', waitMs: gate.waitMs };
    }
  } else if (!plan.usesLocal) {
    return { ok: false, error: 'no-engine-selected' };
  }

  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  } catch (error) {
    await logError('tabCapture', error.message);
    const message = /invoked/i.test(error.message) ? 'capture-not-allowed' : 'capture-failed';
    await patchRuntime({ state: SESSION_STATE.IDLE, error: message });
    return { ok: false, error: message };
  }

  await patchRuntime({
    state: SESSION_STATE.STARTING,
    tabId: tab.id,
    tabTitle: tab.title || '',
    tabUrl: tab.url || '',
    startedAt: Date.now(),
    endedAt: null,
    providerId: sessionKey.providerId,
    keyId: sessionKey.id,
    keyName: sessionKey.name,
    model: sessionKey.model,
    engineMode: plan.mode,
    message: 'starting',
    error: null,
    lastError: null,
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    stats: { sentBytes: 0, recvBytes: 0, reconnects: 0, lines: 0 },
    level: 0,
    subtitle: null,
  });
  setBadge('…', '#4f7cff');

  await ensureOffscreen();
  await ensureContentScript(tab.id);

  starting = true;
  let started;
  try {
    started = await callOffscreen(MSG.OFFSCREEN_START, {
      streamId,
      settings,
      key: sessionKey,
      secret: sessionSecret,
      online,
    });
  } finally {
    starting = false;
  }

  // A failed handshake ends the session inside the offscreen document. Do not
  // overwrite that result with "connecting".
  const afterStart = await getRuntime(true);
  const endedDuringStart =
    afterStart.state === SESSION_STATE.IDLE && Boolean(afterStart.endedAt);

  if (!started || !started.ok || endedDuringStart) {
    const message = (started && started.error) || afterStart.error || 'start-failed';
    await logError('start', message);
    await patchRuntime({ state: SESSION_STATE.ERROR, error: message, message });
    setBadge('!', '#d33');
    await closeOffscreen();
    return { ok: false, error: message };
  }

  if (resolved) limiter.note(resolved.record.id);
  // The offscreen document reports "connecting" and then "live" itself. Do not
  // write a state here: a late write would overwrite "live" and the popup would
  // stay on "connecting" for the whole session.
  return { ok: true, keyId: sessionKey.id, engineMode: plan.mode };
}

async function stopSession({ reason = 'user' } = {}) {
  const runtime = await getRuntime(true);
  if (runtime.state === SESSION_STATE.IDLE) {
    await closeOffscreen();
    setBadge('');
    return { ok: true };
  }
  await callOffscreen(MSG.OFFSCREEN_STOP, { reason });
  const afterStop = await getRuntime(true);
  // The offscreen 'ended' event already finalized the session in the normal case.
  if (afterStop.state !== SESSION_STATE.IDLE) await finalizeSession({ reason });
  return { ok: true };
}

async function finalizeSession({ reason = 'stopped', error = null } = {}) {
  const runtime = await getRuntime(true);
  if (runtime.state === SESSION_STATE.IDLE && runtime.endedAt) return;
  if (runtime.state === SESSION_STATE.IDLE && !runtime.startedAt) return;
  const minutes = runtime.startedAt ? Math.max(0, (Date.now() - runtime.startedAt) / 60000) : 0;
  if (runtime.keyId) {
    await markOutcome(runtime.keyId, {
      ok: Boolean(runtime.state === SESSION_STATE.LIVE),
      failure: error ? error.kind : undefined,
      message: error ? error.message : '',
      usage: { minutes },
      cooldownMs: 60000,
    });
  }
  if (runtime.startedAt) {
    try {
      await addSession({
        id: `${runtime.startedAt}-${Math.random().toString(36).slice(2, 7)}`,
        startedAt: runtime.startedAt,
        endedAt: Date.now(),
        minutes: Number(minutes.toFixed(2)),
        tabTitle: runtime.tabTitle || '',
        tabUrl: runtime.tabUrl || '',
        providerId: runtime.providerId || '',
        keyName: runtime.keyName || '',
        model: runtime.model || '',
        lines: (runtime.stats && runtime.stats.lines) || 0,
        reconnects: (runtime.stats && runtime.stats.reconnects) || 0,
        reason,
      });
    } catch (dbError) {
      await logError('history', dbError.message);
    }
  }
  await patchRuntime({
    state: SESSION_STATE.IDLE,
    endedAt: Date.now(),
    message: reason,
    level: 0,
    subtitle: null,
  });
  setBadge('');
  if (!starting) await closeOffscreen();
}

async function handleFailover({ excludeIds = [], kind, providerId } = {}) {
  const runtime = await getRuntime(true);
  if (runtime.keyId) {
    if (kind === FAILURE.AUTH) {
      await markHealth(runtime.keyId, HEALTH.AUTH, 'auth-failed');
    } else if (kind === FAILURE.QUOTA) {
      const keys = await listKeys();
      const record = keys.find((k) => k.id === runtime.keyId);
      if (record) {
        await markOutcome(runtime.keyId, {
          ok: false,
          failure: FAILURE.QUOTA,
          message: 'quota',
          cooldownMs: 60000,
        });
      }
    }
  }
  const settings = await loadSettings();
  const resolved = await resolveKey({
    providerId: providerId || runtime.providerId || settings.session.providerId,
    manualKeyId: null,
    excludeIds,
  });
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  await patchRuntime({ keyId: resolved.record.id, keyName: resolved.record.name });
  return { ok: true, record: resolved.record, secret: resolved.secret };
}

/**
 * A model of the current key failed: pick another model that the same key
 * may use, and store it on the key so the next session starts with it.
 */
async function handleModelFallback({ keyId, triedModels = [] } = {}) {
  const keys = await listKeys();
  const record = keys.find((k) => k.id === keyId);
  if (!record) return { ok: false, reason: 'key-not-found' };
  if (record.providerId === PROVIDER_IDS.OPENAI_CASCADE) return { ok: false, reason: 'no-model' };
  const secret = await getSecret(keyId);
  if (!secret) return { ok: false, reason: 'secret-missing' };
  try {
    const models = await listModels(secret);
    const next = detectNextProvider(models, triedModels);
    if (!next) return { ok: false, reason: 'no-model' };
    await updateKey(keyId, { model: next.model, providerId: next.providerId });
    await logError('model-fallback', `${record.model} → ${next.model}`);
    return { ok: true, model: next.model, providerId: next.providerId, live: next.live };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

async function forwardSubtitle(subtitle) {
  const runtime = await getRuntime();
  if (!runtime.tabId) return;
  const response = await sendToTab(runtime.tabId, MSG.SUBTITLE_EVENT, { subtitle });
  if (!response || !response.ok) {
    subtitleForwardFailures += 1;
    if (subtitleForwardFailures === 1) await ensureContentScript(runtime.tabId);
  } else {
    subtitleForwardFailures = 0;
  }
}

async function clearSubtitles() {
  const runtime = await getRuntime();
  if (runtime.tabId) await sendToTab(runtime.tabId, MSG.SUBTITLE_EVENT, { clear: true });
}

/* ------------------------------------------------------------------ */
/* Dubbing events from the offscreen document                         */
/* ------------------------------------------------------------------ */

async function handleDubEvent(event) {
  if (!event || typeof event !== 'object') return;
  const runtime = await getRuntime(true);

  switch (event.type) {
    case 'state': {
      const state =
        event.state === SESSION_STATE.LIVE
          ? SESSION_STATE.LIVE
          : event.state === SESSION_STATE.ERROR
            ? SESSION_STATE.ERROR
            : event.state;
      // A session that is live again is not in error any more.
      const patch = { state, message: event.message || '' };
      if (state === SESSION_STATE.LIVE) patch.error = null;
      await patchRuntime(patch);
      if (state === SESSION_STATE.LIVE) setBadge('ON', '#4f7cff');
      else if (state === SESSION_STATE.ERROR) setBadge('!', '#d33');
      break;
    }
    case 'level': {
      runtimeCache = { ...(runtimeCache || runtime), level: event.level || 0 };
      break;
    }
    case 'subtitle': {
      runtimeCache = { ...(runtimeCache || runtime), subtitle: event.subtitle || null };
      await forwardSubtitle(event.subtitle);
      break;
    }
    case 'usage': {
      await patchRuntime({ usage: event.usage }, false);
      break;
    }
    case 'stats': {
      await patchRuntime({ stats: { ...(runtime.stats || {}), ...event.stats } }, false);
      break;
    }
    case 'key-rotated': {
      await patchRuntime({ keyId: event.keyId, keyName: event.name });
      await logError('failover', `key rotated to ${event.name}`);
      break;
    }
    case 'model-rotated': {
      await patchRuntime({ model: event.model, providerId: event.providerId || runtime.providerId });
      break;
    }
    case 'auth-failed': {
      if (event.keyId) await markHealth(event.keyId, HEALTH.AUTH, 'auth-failed');
      break;
    }
    case 'error': {
      await logError(`dub:${event.kind || 'error'}`, event.message || 'unknown');
      const patch = { lastError: String(event.message || 'error').slice(0, 200) };
      if (event.fatal) patch.error = event.message || 'error';
      await patchRuntime(patch);
      break;
    }
    case 'fatal': {
      setBadge('!', '#d33');
      await patchRuntime({
        state: SESSION_STATE.ERROR,
        error: event.error ? event.error.message : 'fatal',
      });
      await finalizeSession({ reason: 'error', error: event.error });
      break;
    }
    case 'ended': {
      await finalizeSession({ reason: event.reason || 'ended', error: event.error });
      break;
    }
    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* Keys and diagnostics                                               */
/* ------------------------------------------------------------------ */

function keyCapability(providerId) {
  if (providerId === PROVIDER_IDS.OPENAI_CASCADE) return 'openai';
  if (providerId === PROVIDER_IDS.GEMINI_CASCADE) return 'generateContent';
  return 'bidiGenerateContent';
}

async function testOpenAiKey(secret, baseUrl) {
  const base = String(baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const response = await fetch(`${base}/models`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(text.slice(0, 300));
    error.httpStatus = response.status;
    throw error;
  }
  let names = [];
  try {
    const json = JSON.parse(text);
    names = (json.data || []).map((m) => m.id);
  } catch {
    names = [];
  }
  return { names, capability: 'openai' };
}

async function testKey({ id }) {
  const keys = await listKeys();
  const record = keys.find((k) => k.id === id);
  if (!record) return { ok: false, error: 'key-not-found' };
  const secret = await getSecret(id);
  if (!secret) return { ok: false, error: 'secret-missing' };
  const settings = await loadSettings();

  try {
    if (record.providerId === PROVIDER_IDS.OPENAI_CASCADE) {
      const result = await testOpenAiKey(secret, settings.advanced.openaiBaseUrl);
      await markHealth(id, HEALTH.OK, '');
      return {
        ok: true,
        capability: 'openai',
        total: result.names.length,
        models: result.names.slice(0, 200),
        modelOk: !record.model || result.names.includes(record.model),
      };
    }

    const models = await listModels(secret);
    const capability = keyCapability(record.providerId);
    const relevant = models.filter((m) => m.methods.includes(capability));
    const model = models.find((m) => m.name === record.model);
    const modelOk = Boolean(model && model.methods.includes(capability));
    await markHealth(id, HEALTH.OK, '');
    return {
      ok: true,
      capability,
      total: models.length,
      models: relevant.length
        ? relevant.map((m) => m.name)
        : models.filter((m) => m.methods.includes('generateContent')).map((m) => m.name),
      modelOk,
      suggested: pickLiveModel(models, record.model),
    };
  } catch (error) {
    const kind = classifyFailure({ httpStatus: error.httpStatus, message: error.message });
    await markHealth(id, kind === FAILURE.AUTH ? HEALTH.AUTH : HEALTH.ERROR, error.message);
    await markOutcome(id, { ok: false, failure: kind, message: error.message });
    return { ok: false, error: error.message, kind };
  }
}

/**
 * Check a key that is not stored yet and report what it can use.
 * Used by the one-field "add key" flow.
 */
async function probeSecret({ secret, providerId } = {}) {
  const invalid = validateSecret(secret);
  if (invalid) return { ok: false, error: invalid };
  const value = String(secret).trim();
  const settings = await loadSettings();
  try {
    if (providerId === PROVIDER_IDS.OPENAI_CASCADE) {
      const result = await testOpenAiKey(value, settings.advanced.openaiBaseUrl);
      return {
        ok: true,
        providerId: PROVIDER_IDS.OPENAI_CASCADE,
        model: result.names[0] || '',
        live: false,
        models: result.names.slice(0, 200),
      };
    }
    const models = await listModels(value);
    const detected = detectProvider(models);
    if (!detected) return { ok: false, error: 'no-usable-model' };
    return { ok: true, ...detected, models: detected.usable.slice(0, 200) };
  } catch (error) {
    const kind = classifyFailure({ httpStatus: error.httpStatus, message: error.message });
    await logError('key-probe', `${kind}: ${error.message}`);
    return { ok: false, error: error.message, kind };
  }
}

/** Add a key from the key alone: detect the provider and model, then activate it. */
async function quickAddKey({ secret, force } = {}) {
  const probe = await probeSecret({ secret });
  let unchecked = null;
  if (!probe.ok) {
    const plan = explainProbeFailure(probe);
    // A probe that fails on the network side (blocked country, firewall) or
    // on an empty model list says nothing bad about the key. With `force` the
    // key is saved anyway, marked as unchecked, so the user can try dubbing.
    if (!force || !plan.save) return probe;
    unchecked = plan.code;
  }
  const settings = await loadSettings();
  const providerId = probe.ok ? probe.providerId : settings.session.providerId;
  const model = probe.ok
    ? probe.model
    : DEFAULT_MODELS[providerId] || settings.session.model;
  const records = await listKeys();
  const name = autoKeyName(
    providerId,
    records.map((r) => r.name),
  );
  const key = await addKey({
    name,
    providerId,
    model,
    secret,
  });
  await markHealth(
    key.id,
    probe.ok ? HEALTH.OK : HEALTH.ERROR,
    probe.ok ? '' : String(probe.error || '').slice(0, 180),
  );
  const next = await saveSettings(
    patchSettings(settings, {
      session: { providerId, model },
      keys: { activeKeyId: key.id },
    }),
  );
  await callOffscreen(MSG.OFFSCREEN_SETTINGS, { settings: next }, 0);
  return {
    ok: true,
    key,
    providerId,
    model,
    live: probe.ok ? probe.live : false,
    models: probe.ok ? probe.models : [],
    unchecked,
  };
}

async function listKeyModels({ id }) {
  const keys = await listKeys();
  const record = keys.find((k) => k.id === id);
  if (!record) return { ok: false, error: 'key-not-found' };
  const secret = await getSecret(id);
  if (!secret) return { ok: false, error: 'secret-missing' };
  const settings = await loadSettings();
  try {
    if (record.providerId === PROVIDER_IDS.OPENAI_CASCADE) {
      const result = await testOpenAiKey(secret, settings.advanced.openaiBaseUrl);
      return { ok: true, models: result.names.slice(0, 200) };
    }
    const models = await listModels(secret);
    const capability = keyCapability(record.providerId);
    return {
      ok: true,
      models: models
        .filter((m) => m.methods.includes(capability))
        .map((m) => m.name)
        .sort(),
    };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Real WebSocket handshake test against the Live API. */
async function probeLiveSocket({ secret, model, settings }) {
  const result = { ok: false, step: 'connect', message: '' };
  const url = `${GEMINI_WS_URL}?key=${encodeURIComponent(secret)}`;
  const setup = {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ['AUDIO'],
      translationConfig: {
        targetLanguageCode: settings.session.targetLang,
        echoTargetLanguage: false,
      },
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  };

  await new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      Object.assign(result, value);
      clearTimeout(timer);
      try {
        socket.close(1000, 'test-done');
      } catch {
        // ignore
      }
      resolve();
    };
    const timer = setTimeout(
      () => finish({ ok: false, step: 'timeout', message: 'no setupComplete in 12s' }),
      12000,
    );
    const socket = new LiveSocket({
      url,
      onOpen: () => socket.sendJson({ setup }),
      onMessage: (message) => {
        if (message.setupComplete) finish({ ok: true, step: 'setupComplete', message: 'live session ready' });
        else if (message.error) finish({ ok: false, step: 'api-error', message: JSON.stringify(message.error).slice(0, 300) });
      },
      onClose: (info) =>
        finish({ ok: false, step: 'closed', message: `closed ${info.code} ${info.reason || ''}`.trim() }),
      onError: (error) => finish({ ok: false, step: 'socket', message: error.message }),
    });
    socket.connect();
  });
  return result;
}

async function runSelfTest() {
  const steps = [];
  const settings = await loadSettings();
  steps.push({ name: 'settings', ok: true, detail: `${settings.session.providerId} → ${settings.session.targetLang}` });

  const keys = await listKeys();
  const resolved = await resolveKey({
    providerId: settings.session.providerId,
    manualKeyId: settings.keys.activeKeyId,
  });
  steps.push({
    name: 'key-selection',
    ok: resolved.ok,
    detail: resolved.ok ? `${resolved.record.name} (${resolved.record.providerId})` : resolved.reason,
  });
  if (!resolved.ok) return { ok: false, steps, keys: keys.map(publicView) };

  const secret = resolved.secret;
  const isLive = [PROVIDER_IDS.LIVE_TRANSLATE, PROVIDER_IDS.LIVE_CONVERSATIONAL].includes(
    resolved.record.providerId,
  );

  if (isLive) {
    let models = [];
    let listError = '';
    try {
      models = await listModels(secret);
      steps.push({ name: 'model-list', ok: models.length > 0, detail: `${models.length} models` });
    } catch (error) {
      listError = error.message;
      steps.push({ name: 'model-list', ok: false, detail: error.message });
    }

    if (models.length) {
      const requested = models.find((m) => m.name === resolved.record.model);
      const supported = Boolean(requested && requested.methods.includes('bidiGenerateContent'));
      const fallback = supported ? requested.name : pickLiveModel(models, resolved.record.model);
      steps.push({
        name: 'model-support',
        ok: supported,
        detail: supported
          ? `${requested.name} supports bidiGenerateContent`
          : `${resolved.record.model} unsupported${fallback ? `, try ${fallback.name}` : ''}`,
      });
      if (fallback) {
        const probe = await probeLiveSocket({ secret, model: fallback.name, settings });
        steps.push({
          name: 'live-handshake',
          ok: probe.ok,
          detail: `${fallback.name}: ${probe.message}`,
        });
      }
    } else {
      steps.push({ name: 'live-handshake', ok: false, detail: listError || 'skipped' });
    }
  } else {
    const probe = await testKey({ id: resolved.record.id });
    steps.push({
      name: 'rest-key',
      ok: probe.ok,
      detail: probe.ok ? `${probe.total} models available` : probe.error,
    });
  }

  const ok = steps.every((step) => step.ok);
  return { ok, steps, keyName: resolved.record.name, models: undefined };
}

/* ------------------------------------------------------------------ */
/* Message router                                                     */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object' || !message.type) return false;
  const payload = message.payload || {};
  const respond = (promise) => {
    Promise.resolve(promise)
      .then((value) => sendResponse(value === undefined ? { ok: true } : value))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  };

  switch (message.type) {
    case MSG.START_SESSION:
      return respond(startSession(payload));
    case MSG.STOP_SESSION:
      return respond(stopSession(payload));
    case MSG.GET_STATE:
      return respond(
        (async () => {
          const runtime = await getRuntime(true);
          const settings = await loadSettings();
          const keys = await listKeys();
          return { ok: true, runtime, settings, keys: keys.map(publicView) };
        })(),
      );
    case MSG.GET_SETTINGS:
      return respond((async () => ({ ok: true, settings: await loadSettings() }))());
    case MSG.UPDATE_SETTINGS:
      return respond(
        (async () => {
          const current = await loadSettings();
          const next = await saveSettings(patchSettings(current, payload.patch || payload));
          await callOffscreen(MSG.OFFSCREEN_SETTINGS, { settings: next }, 0);
          return { ok: true, settings: next };
        })(),
      );
    case MSG.KEY_LIST:
      return respond(
        (async () => ({ ok: true, keys: (await listKeys()).map(publicView) }))(),
      );
    case MSG.KEY_ADD:
      return respond(
        (async () => {
          const key = await addKey(payload);
          // A key the user adds by hand is the key they want to use now.
          const settings = await loadSettings();
          const next = await saveSettings(
            patchSettings(settings, {
              session: { providerId: key.providerId, model: key.model },
              keys: { activeKeyId: key.id },
            }),
          );
          await callOffscreen(MSG.OFFSCREEN_SETTINGS, { settings: next }, 0);
          return { ok: true, key };
        })(),
      );
    case MSG.KEY_PROBE:
      return respond(probeSecret(payload));
    case MSG.KEY_QUICK_ADD:
      return respond(quickAddKey(payload));
    case MSG.KEY_UPDATE:
      return respond(
        (async () => {
          const key = await updateKey(payload.id, payload.patch);
          // A model or provider edit on the running key applies to the live
          // session at once, not after the next start.
          const runtime = await getRuntime(true);
          if (runtime.keyId === payload.id && (await hasOffscreen())) {
            const secret = await getSecret(payload.id);
            if (secret) await callOffscreen(MSG.OFFSCREEN_KEY, { key, secret }, 0);
          }
          return { ok: true, key };
        })(),
      );
    case MSG.KEY_DELETE:
      return respond((async () => ({ ok: true, deleted: await deleteKey(payload.id) }))());
    case MSG.KEY_TEST:
      return respond(testKey(payload));
    case MSG.KEY_MODELS:
      return respond(listKeyModels(payload));
    case MSG.ENGINE_PAIR:
      return respond(
        (async () => {
          const settings = await loadSettings();
          const answer = await pairRuntime(settings, payload.code);
          if (!answer.ok) return answer;
          const next = await saveSettings(patchSettings(settings, {
            engine: { runtimeToken: answer.token },
          }));
          return { ok: true, settings: next, port: answer.port };
        })(),
      );
    case MSG.ENGINE_AUTOPAIR:
      return respond(
        (async () => {
          const settings = await loadSettings();
          const answer = await pairRuntimeAuto(settings);
          if (!answer.ok) return answer;
          const next = await saveSettings(
            patchSettings(settings, { engine: { runtimeToken: answer.token } }),
          );
          return { ok: true, settings: next, port: answer.port, automatic: true };
        })(),
      );
    case MSG.ENGINE_SETUP:
      // One call installs the programs and the models that fit this machine.
      return respond(
        engineCall('/v1/setup', {
          method: 'POST',
          body: {
            profile: payload.profile || 'auto',
            sourceLang: payload.sourceLang || 'auto',
            targetLang: payload.targetLang || 'fa',
          },
          timeoutMs: 30000,
        }),
      );
    case MSG.ENGINE_STATUS:
      return respond(engineCall('/v1/status'));
    case MSG.ENGINE_HARDWARE:
      return respond(engineCall('/v1/hardware'));
    case MSG.ENGINE_RECOMMEND:
      return respond(
        engineCall(
          `/v1/recommend?source=${encodeURIComponent(payload.sourceLang || 'auto')}&target=${encodeURIComponent(
            payload.targetLang || 'fa',
          )}`,
        ),
      );
    case MSG.ENGINE_MODELS:
      return respond(engineCall('/v1/models'));
    case MSG.ENGINE_INSTALL:
      return respond(engineCall('/v1/install', { method: 'POST', body: { models: payload.models } }));
    case MSG.ENGINE_JOB:
      return respond(
        engineCall(`/v1/jobs/${encodeURIComponent(payload.id)}`, {
          method: payload.cancel ? 'DELETE' : 'GET',
        }),
      );
    case MSG.ENGINE_DELETE:
      return respond(
        engineCall(`/v1/models/${encodeURIComponent(payload.id)}`, { method: 'DELETE' }),
      );
    case MSG.SELF_TEST:
      return respond(runSelfTest());
    case MSG.LOG_LIST:
      return respond((async () => ({ ok: true, errors: await listErrors() }))());
    case MSG.LOG_CLEAR:
      return respond((async () => {
        await clearErrors();
        return { ok: true };
      })());
    case MSG.HISTORY_LIST:
      return respond((async () => ({ ok: true, sessions: await listSessions(50) }))());
    case MSG.HISTORY_CLEAR:
      return respond((async () => {
        await clearSessions();
        return { ok: true };
      })());
    case MSG.DUB_EVENT:
      dubEventQueue = dubEventQueue.then(() => handleDubEvent(payload)).catch(() => {});
      sendResponse({ ok: true });
      return false;
    case MSG.REQUEST_FAILOVER:
      return respond(handleFailover(payload));
    case MSG.REQUEST_MODEL_FALLBACK:
      return respond(handleModelFallback(payload));
    case MSG.CONTENT_PING:
      sendResponse({ ok: true });
      return false;
    default:
      return false;
  }
});

/* ------------------------------------------------------------------ */
/* Lifecycle                                                          */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    const stored = await getLocal('shm.settings', null);
    if (!stored) await saveSettings(await loadSettings());
    await patchRuntime({ state: SESSION_STATE.IDLE }, true);
    if (details.reason === 'install') chrome.runtime.openOptionsPage();
  } catch (error) {
    await logError('install', error.message);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  runtimeCache = null;
  await closeOffscreen();
  setBadge('');
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const runtime = await getRuntime();
  if (runtime.tabId === tabId) await stopSession({ reason: 'tab-closed' });
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  const runtime = await getRuntime();
  if (runtime.tabId !== tabId || !changeInfo.url) return;
  if (RESTRICTED.test(changeInfo.url)) await stopSession({ reason: 'tab-restricted' });
});

self.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  logError('unhandled', reason && reason.message ? reason.message : String(reason));
});
