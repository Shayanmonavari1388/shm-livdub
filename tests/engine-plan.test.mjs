import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEnginePlan } from '../extension/core/engine.js';
import { normalizeSettings, patchSettings } from '../extension/core/settings.js';
import { PROVIDER_IDS } from '../extension/core/constants.js';
import {
  isLoopbackUrl,
  pcmToBase64,
  base64ToPcm,
  runtimeBase,
} from '../extension/core/runtime-client.js';

test('the default settings keep the online engine untouched', () => {
  const settings = normalizeSettings(null);
  assert.equal(settings.engine.mode, 'online');
  const plan = resolveEnginePlan(settings);
  assert.deepEqual(plan.stages, { stt: 'online', translate: 'online', tts: 'online' });
  assert.equal(plan.providerId, settings.session.providerId);
  assert.equal(plan.needsKey, true);
  assert.equal(plan.usesLocal, false);
});

test('local mode needs no API key and uses the local provider', () => {
  const settings = patchSettings(null, { engine: { mode: 'local' } });
  const plan = resolveEnginePlan(settings);
  assert.equal(plan.mode, 'local');
  assert.equal(plan.providerId, PROVIDER_IDS.LOCAL_CASCADE);
  assert.equal(plan.needsKey, false);
  assert.equal(plan.usesOnline, false);
});

test('hybrid mode runs each stage where the user chose', () => {
  const settings = patchSettings(null, {
    engine: { mode: 'hybrid', stages: { stt: 'local', translate: 'online', tts: 'local' } },
  });
  const plan = resolveEnginePlan(settings);
  assert.deepEqual(plan.stages, { stt: 'local', translate: 'online', tts: 'local' });
  assert.equal(plan.providerId, PROVIDER_IDS.LOCAL_CASCADE);
  assert.equal(plan.needsKey, true, 'the online translation stage needs a key');
  assert.equal(plan.translateOnline, true);
  assert.equal(plan.ttsOnline, false);
});

test('an all-online hybrid plan uses the normal online provider', () => {
  const settings = patchSettings(null, {
    engine: { mode: 'hybrid', stages: { stt: 'online', translate: 'online', tts: 'online' } },
  });
  const plan = resolveEnginePlan(settings);
  assert.equal(plan.providerId, settings.session.providerId);
  assert.equal(plan.usesLocal, false);
});

test('an online plan never points at the local provider', () => {
  const settings = patchSettings(null, {
    engine: { mode: 'online' },
    session: { providerId: PROVIDER_IDS.LOCAL_CASCADE },
  });
  const plan = resolveEnginePlan(settings);
  assert.equal(plan.providerId, PROVIDER_IDS.LIVE_TRANSLATE);
});

test('bad engine values fall back to safe defaults', () => {
  const settings = normalizeSettings({
    engine: { mode: 'cloud', profile: 'max', stages: { stt: 'magic' } },
  });
  assert.equal(settings.engine.mode, 'online');
  assert.equal(settings.engine.profile, 'auto');
  assert.equal(settings.engine.stages.stt, 'local');
});

test('only a loopback runtime address is stored', () => {
  const remote = normalizeSettings({ engine: { runtimeUrl: 'http://evil.example.com:8747' } });
  assert.equal(remote.engine.runtimeUrl, 'http://127.0.0.1:8747');
  const local = normalizeSettings({ engine: { runtimeUrl: 'http://127.0.0.1:9000/' } });
  assert.equal(local.engine.runtimeUrl, 'http://127.0.0.1:9000');
  assert.equal(isLoopbackUrl('http://localhost:8747'), true);
  assert.equal(isLoopbackUrl('https://api.example.com'), false);
});

test('PCM survives the base64 trip to the runtime', () => {
  const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234]);
  const back = base64ToPcm(pcmToBase64(pcm));
  assert.deepEqual(Array.from(back), Array.from(pcm));
});

test('the runtime base url has no trailing slash', () => {
  assert.equal(runtimeBase({ engine: { runtimeUrl: 'http://127.0.0.1:8747/' } }), 'http://127.0.0.1:8747');
});
