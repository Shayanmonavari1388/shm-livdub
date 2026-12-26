import test from 'node:test';
import assert from 'node:assert/strict';
import { detectProvider, autoKeyName } from '../extension/api-manager/auto-key.js';
import { PROVIDER_IDS } from '../extension/core/constants.js';

const liveTranslate = {
  name: 'gemini-3.5-live-translate-preview',
  methods: ['bidiGenerateContent'],
};
const nativeAudio = {
  name: 'gemini-2.5-flash-native-audio-preview-09-2025',
  methods: ['bidiGenerateContent'],
};
const flash = { name: 'gemini-2.5-flash', methods: ['generateContent'] };
const pro = { name: 'gemini-2.5-pro', methods: ['generateContent'] };

test('a key with a live translate model gets the live translate provider', () => {
  const result = detectProvider([flash, nativeAudio, liveTranslate]);
  assert.equal(result.providerId, PROVIDER_IDS.LIVE_TRANSLATE);
  assert.equal(result.model, liveTranslate.name);
  assert.equal(result.live, true);
  assert.deepEqual(result.usable, [nativeAudio.name, liveTranslate.name]);
});

test('a key with only native audio gets the conversational provider', () => {
  const result = detectProvider([flash, nativeAudio]);
  assert.equal(result.providerId, PROVIDER_IDS.LIVE_CONVERSATIONAL);
  assert.equal(result.model, nativeAudio.name);
  assert.equal(result.live, true);
});

test('a key without live models falls back to the REST cascade', () => {
  const result = detectProvider([pro, flash]);
  assert.equal(result.providerId, PROVIDER_IDS.GEMINI_CASCADE);
  assert.equal(result.model, flash.name);
  assert.equal(result.live, false);
});

test('a key with no usable model is rejected', () => {
  assert.equal(detectProvider([{ name: 'embedding-001', methods: ['embedContent'] }]), null);
  assert.equal(detectProvider([]), null);
  assert.equal(detectProvider(null), null);
});

test('automatic key names are unique', () => {
  assert.equal(autoKeyName(PROVIDER_IDS.LIVE_TRANSLATE, []), 'Gemini Live 1');
  assert.equal(autoKeyName(PROVIDER_IDS.LIVE_TRANSLATE, ['Gemini Live 1']), 'Gemini Live 2');
  assert.equal(autoKeyName(PROVIDER_IDS.GEMINI_CASCADE, []), 'Gemini 1');
  assert.equal(autoKeyName(PROVIDER_IDS.OPENAI_CASCADE, []), 'OpenAI 1');
  assert.equal(autoKeyName(PROVIDER_IDS.LIVE_TRANSLATE, ['gemini live 1', 'Gemini Live 2']), 'Gemini Live 3');
});
