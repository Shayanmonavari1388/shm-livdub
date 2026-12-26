import test from 'node:test';
import assert from 'node:assert/strict';
import { DubController, needsNewSession } from '../extension/ai/dub-controller.js';
import { DEFAULT_SETTINGS, normalizeSettings, patchSettings } from '../extension/core/settings.js';

const base = normalizeSettings(DEFAULT_SETTINGS);

function fakeAudio() {
  return {
    start: async () => ({ captureRate: 48000, playbackRate: 48000 }),
    stop: async () => {},
    playPcm: () => {},
    clearPlayback: () => {},
    applySettings: () => {},
    setPaused: () => {},
  };
}

function makeController(settings = base) {
  return new DubController({
    settings,
    audio: fakeAudio(),
    key: { id: 'k1', name: 'Gemini Live 1', providerId: 'gemini-live-translate', model: 'm' },
    secret: 'test-secret',
    emit: () => {},
    requestFailover: async () => ({ ok: false, reason: 'no-key' }),
    requestModelFallback: async () => ({ ok: false, reason: 'no-model' }),
  });
}

test('a target language change needs a new session', () => {
  const next = patchSettings(base, { session: { targetLang: 'en' } });
  assert.equal(needsNewSession(base, next), true);
});

test('a voice, provider or instruction change needs a new session', () => {
  assert.equal(needsNewSession(base, patchSettings(base, { audio: { voiceName: 'Kore' } })), true);
  assert.equal(
    needsNewSession(base, patchSettings(base, { session: { providerId: 'gemini-cascade' } })),
    true,
  );
  assert.equal(
    needsNewSession(base, patchSettings(base, { session: { systemInstruction: 'be short' } })),
    true,
  );
});

test('volume, mix mode and subtitle changes apply without a restart', () => {
  assert.equal(needsNewSession(base, patchSettings(base, { audio: { dubVolume: 0.4 } })), false);
  assert.equal(needsNewSession(base, patchSettings(base, { audio: { mode: 'dub' } })), false);
  assert.equal(
    needsNewSession(base, patchSettings(base, { subtitles: { fontSize: 24, enabled: false } })),
    false,
  );
});

test('a model edit on the running key reopens the live session', () => {
  const controller = makeController();
  controller.state = 'live';
  controller.rekey(
    { id: 'k1', name: 'Gemini Live 1', providerId: 'gemini-live-translate', model: 'gemini-4-live-translate' },
    'new-secret',
  );
  assert.equal(controller.key.model, 'gemini-4-live-translate');
  assert.equal(controller.secret, 'new-secret');
  assert.ok(controller.settingsTimer, 'a model edit must schedule a reopen');

  clearTimeout(controller.settingsTimer);
  controller.settingsTimer = null;

  const idle = makeController();
  idle.rekey({ id: 'k1', model: 'other' }, 'other-secret');
  assert.equal(idle.settingsTimer, null, 'an idle session must not reopen');
});

test('applySettings schedules a reopen only for setup settings', () => {
  const controller = makeController();
  controller.state = 'live';
  controller.applySettings(patchSettings(base, { audio: { dubVolume: 0.5 } }));
  assert.equal(controller.settingsTimer, null, 'a volume change must not reopen the session');

  controller.applySettings(patchSettings(base, { session: { targetLang: 'en' } }));
  assert.ok(controller.settingsTimer, 'a language change must schedule a reopen');

  clearTimeout(controller.settingsTimer);
  controller.settingsTimer = null;
  controller.closed = true;
});
