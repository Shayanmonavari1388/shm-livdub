/**
 * Offscreen document: owns the tab audio pipeline and the provider session.
 * It never stores settings or keys; the service worker sends what is needed.
 */
import { AUDIO, MSG, SESSION_STATE } from '../core/constants.js';
import { normalizeSettings } from '../core/settings.js';
import { sendRuntime } from '../core/messages.js';
import { AudioEngine } from '../audio/audio-engine.js';
import { DubController } from '../ai/dub-controller.js';

let controller = null;
let engine = null;
let settings = normalizeSettings(null);
let lastLevelSent = 0;
let lastStatsSent = 0;

function emit(event) {
  if (!event) return;
  const now = Date.now();
  if (event.type === 'level') {
    if (now - lastLevelSent < 220) return;
    lastLevelSent = now;
  }
  if (event.type === 'stats') {
    if (now - lastStatsSent < 1500) return;
    lastStatsSent = now;
  }
  sendRuntime(MSG.DUB_EVENT, event);
}

function buildEngine() {
  return new AudioEngine({
    onPcm: (pcm) => {
      if (controller) controller.session?.pushAudio(pcm);
    },
    onLevel: (level) => emit({ type: 'level', level }),
    onPlaybackStats: (stats) => emit({ type: 'playback', stats }),
    onError: (error) => emit({ type: 'error', kind: 'audio', message: error.message }),
  });
}

async function startSession({ streamId, settings: incoming, key, secret, online = null }) {
  await stopSession('restart');
  settings = normalizeSettings(incoming);
  engine = buildEngine();
  controller = new DubController({
    settings,
    audio: engine,
    key,
    secret,
    // Hybrid mode: the online key for the stages that run online.
    sessionOptions: online ? { online } : {},
    emit,
    requestFailover: async ({ excludeIds, kind }) => {
      const response = await sendRuntime(MSG.REQUEST_FAILOVER, {
        excludeIds,
        kind,
        providerId: key.providerId,
      });
      return response;
    },
    requestModelFallback: async ({ keyId, triedModels }) =>
      sendRuntime(MSG.REQUEST_MODEL_FALLBACK, { keyId, triedModels }),
  });
  await controller.start(streamId);
  // A failed handshake is reported here so the popup shows the real reason
  // instead of a generic start error.
  if (controller.lastError) {
    return { ok: false, error: controller.lastError.message || 'start-failed' };
  }
  return { ok: true };
}

async function stopSession(reason = 'stop') {
  if (controller) {
    try {
      await controller.stop(reason);
    } catch {
      // ignore
    }
    controller = null;
  }
  if (engine) {
    try {
      await engine.stop();
    } catch {
      // ignore
    }
    engine = null;
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;
  const { type, payload = {} } = message;

  if (type === MSG.OFFSCREEN_START) {
    startSession(payload)
      .then((result) => sendResponse(result))
      .catch((error) => {
        emit({ type: 'error', kind: 'start', message: error.message });
        sendResponse({ ok: false, error: error.message });
      });
    return true;
  }

  if (type === MSG.OFFSCREEN_STOP) {
    stopSession(payload.reason || 'stop')
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (type === MSG.OFFSCREEN_SETTINGS) {
    settings = normalizeSettings(payload.settings);
    if (controller) controller.applySettings(settings);
    else if (engine) engine.applySettings(settings);
    sendResponse({ ok: true });
    return false;
  }

  if (type === MSG.OFFSCREEN_KEY) {
    if (controller) controller.rekey(payload.key, payload.secret);
    sendResponse({ ok: true });
    return false;
  }

  if (type === MSG.OFFSCREEN_PING) {
    sendResponse({
      ok: true,
      running: Boolean(controller),
      state: controller ? controller.state : SESSION_STATE.IDLE,
      sampleRate: AUDIO.MODEL_SAMPLE_RATE,
    });
    return false;
  }

  return false;
});
