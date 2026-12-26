import test from 'node:test';
import assert from 'node:assert/strict';
import { detectNextProvider } from '../extension/api-manager/auto-key.js';
import { isModelProblem } from '../extension/ai/dub-controller.js';
import { PROVIDER_IDS } from '../extension/core/constants.js';

const liveTranslate = { name: 'gemini-3.5-live-translate-preview', methods: ['bidiGenerateContent'] };
const nativeAudio = { name: 'gemini-2.5-flash-native-audio-preview-09-2025', methods: ['bidiGenerateContent'] };
const flash = { name: 'gemini-2.5-flash', methods: ['generateContent'] };
const pro = { name: 'gemini-2.5-pro', methods: ['generateContent'] };

test('a failed model is replaced by the next model of the same key', () => {
  const next = detectNextProvider([liveTranslate, nativeAudio, flash], [liveTranslate.name]);
  assert.equal(next.providerId, PROVIDER_IDS.LIVE_CONVERSATIONAL);
  assert.equal(next.model, nativeAudio.name);
});

test('the provider follows the model that is still allowed', () => {
  const next = detectNextProvider([liveTranslate, flash], [liveTranslate.name]);
  assert.equal(next.providerId, PROVIDER_IDS.GEMINI_CASCADE);
  assert.equal(next.model, flash.name);
});

test('a model name with the models/ prefix is also skipped', () => {
  const next = detectNextProvider([liveTranslate, nativeAudio], [`models/${liveTranslate.name}`]);
  assert.equal(next.model, nativeAudio.name);
});

test('one slow handshake does not replace the live model', () => {
  // The key keeps its live translation model after a single timeout, which the
  // network can cause. Only a real model error or a timeout that repeats
  // switches the model.
  assert.equal(isModelProblem('transient', 'setup-timeout', 1), false);
  assert.equal(isModelProblem('transient', 'setup-timeout', 2), true);
  assert.equal(isModelProblem('invalid', 'model does not support audio'), true);
  assert.equal(isModelProblem('transient', 'socket closed (1006)', 3), false);
  assert.equal(isModelProblem('auth', 'api key not valid'), false);
});

test('no model left means no fallback', () => {
  assert.equal(detectNextProvider([liveTranslate], [liveTranslate.name]), null);
  assert.equal(detectNextProvider([], []), null);
  assert.equal(detectNextProvider([flash, pro], [flash.name, pro.name]), null);
});
