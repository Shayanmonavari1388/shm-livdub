import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioEngine, BACKGROUND_FLOOR } from '../extension/audio/audio-engine.js';
import { normalizeSettings } from '../extension/core/settings.js';

function fakeGain() {
  const calls = [];
  return {
    gain: {
      value: 1,
      setTargetAtTime(value, time) {
        calls.push({ value, time });
      },
    },
    last() {
      return calls[calls.length - 1];
    },
  };
}

/** Engine with fake audio nodes, so gain changes can be read in Node. */
function withMix(audioPatch) {
  const settings = normalizeSettings({ audio: audioPatch });
  const engine = new AudioEngine({});
  const original = fakeGain();
  const dub = fakeGain();
  engine.originalGain = original;
  engine.dubGain = dub;
  engine.captureCtx = { currentTime: 4 };
  engine.playbackCtx = { currentTime: 9 };
  engine.playbackNode = { port: { postMessage() {} } };
  engine.captureWorklet = { port: { postMessage() {} } };
  engine.applySettings(settings);
  return { settings, original, dub };
}

test('mix mode both keeps the chosen original level under the dub', () => {
  const { original, dub } = withMix({ mode: 'both', originalVolume: 0.5, dubVolume: 0.8 });
  assert.equal(original.last().value, 0.5);
  assert.equal(dub.last().value, 0.8);
});

test('dub only keeps the background audio audible by default', () => {
  const { settings, original, dub } = withMix({ mode: 'dub', originalVolume: 0.15 });
  assert.equal(settings.audio.keepBackground, true);
  assert.equal(original.last().value, BACKGROUND_FLOOR);
  assert.ok(original.last().value > 0, 'background music must not be muted');
  assert.equal(dub.last().value, 1);
});

test('dub only mutes the original when keepBackground is off', () => {
  const { original } = withMix({ mode: 'dub', keepBackground: false, originalVolume: 0.8 });
  assert.equal(original.last().value, 0);
});

test('original mode silences the dub and plays the tab at full level', () => {
  const { original, dub } = withMix({ mode: 'original' });
  assert.equal(original.last().value, 1);
  assert.equal(dub.last().value, 0);
});

test('each gain follows the clock of its own audio context', () => {
  const { original, dub } = withMix({ mode: 'both' });
  assert.equal(original.last().time, 4);
  assert.equal(dub.last().time, 9);
});

test('keepBackground is a boolean setting with a safe default', () => {
  assert.equal(normalizeSettings(null).audio.keepBackground, true);
  assert.equal(normalizeSettings({ audio: { keepBackground: false } }).audio.keepBackground, false);
  assert.equal(normalizeSettings({ audio: { keepBackground: 'yes' } }).audio.keepBackground, true);
});
