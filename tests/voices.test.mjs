import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_VOICES,
  GEMINI_VOICE_GENDER,
  OPENAI_VOICES,
  voiceOptionsFor,
  voicesByGender,
  voicePickerModel,
} from '../extension/speech/voices.js';
import { normalizeSettings } from '../extension/core/settings.js';
import { LiveTranslateSession } from '../extension/providers/gemini-live-translate.js';
import { t } from '../extension/core/i18n.js';

test('every Gemini voice has a gender and the groups do not overlap', () => {
  for (const voice of GEMINI_VOICES) {
    assert.ok(
      GEMINI_VOICE_GENDER[voice] === 'female' || GEMINI_VOICE_GENDER[voice] === 'male',
      `${voice} needs a gender`,
    );
  }
  assert.equal(Object.keys(GEMINI_VOICE_GENDER).length, GEMINI_VOICES.length);
  const female = voicesByGender('female');
  const male = voicesByGender('male');
  assert.ok(female.length >= 10, `only ${female.length} female voices`);
  assert.ok(male.length >= 10, `only ${male.length} male voices`);
  for (const voice of female) assert.equal(male.includes(voice), false);
  assert.equal(female.length + male.length, GEMINI_VOICES.length);
  // Spot check against the official voice table.
  assert.equal(GEMINI_VOICE_GENDER.Kore, 'female');
  assert.equal(GEMINI_VOICE_GENDER.Puck, 'male');
  assert.equal(GEMINI_VOICE_GENDER.Charon, 'male');
  assert.equal(GEMINI_VOICE_GENDER.Leda, 'female');
});

test('the voice list depends on the provider', () => {
  assert.deepEqual(voiceOptionsFor('openai-compatible-cascade'), OPENAI_VOICES);
  assert.deepEqual(voiceOptionsFor('gemini-live-translate'), GEMINI_VOICES);
});

test('automatic voice keeps the speaker voice, a fixed voice replaces it', () => {
  const auto = new LiveTranslateSession({
    model: 'm',
    settings: normalizeSettings({ audio: { voiceName: '' } }),
    secret: 'k',
  });
  assert.equal(auto.buildSetup({}).generationConfig.speechConfig, undefined);

  const fixed = new LiveTranslateSession({
    model: 'm',
    settings: normalizeSettings({ audio: { voiceName: 'Puck' } }),
    secret: 'k',
  });
  assert.equal(
    fixed.buildSetup({}).generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    'Puck',
  );
});

test('a chosen voice survives normalization', () => {
  const settings = normalizeSettings({ audio: { voiceName: 'Zephyr' } });
  assert.equal(settings.audio.voiceName, 'Zephyr');
});

test('the picker lists automatic first, then a group per gender', () => {
  const labels = { auto: 'خودکار', female: 'زن', male: 'مرد', custom: 'دلخواه' };
  const model = voicePickerModel('gemini-live-translate', labels);
  assert.equal(model.options.length, 1);
  assert.equal(model.options[0].value, '');
  assert.equal(model.options[0].label, 'خودکار');
  assert.deepEqual(model.groups.map((g) => g.label), ['زن', 'مرد']);
  const total = model.groups.reduce((sum, g) => sum + g.options.length, 0);
  assert.equal(total, GEMINI_VOICES.length);
  assert.equal(model.extra, null);
});

test('the picker keeps a saved value that is not listed', () => {
  const model = voicePickerModel('gemini-live-translate', {}, 'SomeCustomVoice');
  assert.deepEqual(model.extra, { value: 'SomeCustomVoice', label: 'Custom: SomeCustomVoice' });
  const listed = voicePickerModel('gemini-live-translate', {}, 'Kore');
  assert.equal(listed.extra, null);
});

test('the OpenAI provider gets a flat list without gender groups', () => {
  const model = voicePickerModel('openai-compatible-cascade', {});
  assert.equal(model.groups.length, 0);
  assert.equal(model.options.length, OPENAI_VOICES.length + 1);
});

test('the picker labels exist in both languages', () => {
  for (const key of [
    'audio.voice',
    'audio.voiceHelp',
    'audio.voiceAuto',
    'audio.voiceFemale',
    'audio.voiceMale',
    'audio.voiceCustom',
  ]) {
    const fa = t(key, 'fa');
    const en = t(key, 'en');
    assert.notEqual(fa, key, `${key} is missing in fa`);
    assert.notEqual(en, key, `${key} is missing in en`);
    assert.notEqual(fa, en, `${key} is not translated`);
  }
});
