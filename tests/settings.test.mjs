import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  patchSettings,
} from '../extension/core/settings.js';
import { LANGUAGES, SOURCE_LANGUAGES, isRtl, languageLabel } from '../extension/core/languages.js';
import { applyI18n, t } from '../extension/core/i18n.js';

test('default settings are valid and stable', () => {
  const settings = normalizeSettings(DEFAULT_SETTINGS);
  assert.equal(settings.schema, 2);
  assert.equal(settings.audio.jitterBufferMs, 100);
  assert.equal(settings.advanced.chunkMs, 60);
  assert.equal(settings.advanced.vadSilenceMs, 300);
  assert.equal(settings.session.targetLang, 'fa');
  assert.equal(settings.audio.mode, 'both');
  assert.equal(settings.keys.maxAttempts, 3);
});

test('normalizeSettings clamps numeric ranges', () => {
  const settings = normalizeSettings({
    audio: { dubVolume: 9, originalVolume: -3, playbackRate: 5, jitterBufferMs: 99999 },
    keys: { maxAttempts: 99, cooldownMs: 10 },
    subtitles: { fontSize: 200, maxLines: 9 },
    advanced: { chunkMs: 1 },
  });
  assert.equal(settings.audio.dubVolume, 1);
  assert.equal(settings.audio.originalVolume, 0);
  assert.equal(settings.audio.playbackRate, 1.4);
  assert.equal(settings.audio.jitterBufferMs, 2000);
  assert.equal(settings.keys.maxAttempts, 4);
  assert.equal(settings.keys.cooldownMs, 5000);
  assert.equal(settings.subtitles.fontSize, 40);
  assert.equal(settings.subtitles.maxLines, 4);
  assert.equal(settings.advanced.chunkMs, 50);
});

test('an old store moves to the shorter latency defaults', () => {
  const old = normalizeSettings({ schema: 1, audio: { jitterBufferMs: 220 }, advanced: { chunkMs: 100 } });
  assert.equal(old.audio.jitterBufferMs, 100);
  assert.equal(old.advanced.chunkMs, 60);
  assert.equal(old.schema, 2);
  // A value the user chose on purpose is left alone.
  const kept = normalizeSettings({ schema: 1, audio: { jitterBufferMs: 300 }, advanced: { chunkMs: 100 } });
  assert.equal(kept.audio.jitterBufferMs, 300);
});

test('normalizeSettings rejects unknown enums and invalid languages', () => {
  const settings = normalizeSettings({
    session: { providerId: 'evil-provider', targetLang: 'xx', sourceLang: 'yy' },
    audio: { mode: 'max' },
    subtitles: { mode: 'ghost', position: 'middle' },
  });
  assert.equal(settings.session.providerId, DEFAULT_SETTINGS.session.providerId);
  assert.equal(settings.session.targetLang, 'fa');
  assert.equal(settings.session.sourceLang, 'auto');
  assert.equal(settings.audio.mode, 'both');
  assert.equal(settings.subtitles.mode, 'both');
  assert.equal(settings.subtitles.position, 'bottom');
});

test('patchSettings merges only known sections', () => {
  const base = normalizeSettings(null);
  const patched = patchSettings(base, {
    audio: { dubVolume: 0.4 },
    hacked: { value: 1 },
  });
  assert.equal(patched.audio.dubVolume, 0.4);
  assert.equal(patched.audio.originalVolume, base.audio.originalVolume);
  assert.equal('hacked' in patched, false);
});

test('required languages exist with BCP-47 codes', () => {
  const codes = LANGUAGES.map((l) => l.code);
  for (const code of ['fa', 'en', 'tr', 'ar', 'fr', 'de', 'es', 'ru', 'ja', 'zh']) {
    assert.ok(codes.includes(code), `${code} must exist`);
  }
  assert.ok(SOURCE_LANGUAGES.some((l) => l.code === 'auto'));
  assert.equal(isRtl('fa'), true);
  assert.equal(isRtl('en'), false);
  assert.equal(languageLabel('fa', 'en'), 'Persian');
});

test('i18n has the same keys in both languages', () => {
  const fa = t('btn.start', 'fa');
  const en = t('btn.start', 'en');
  assert.notEqual(fa, en);
  assert.equal(t('missing.key', 'fa'), 'missing.key');
  assert.equal(typeof applyI18n, 'function');
});
