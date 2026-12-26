import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'extension/audio/pcm-capture-worklet.js'), 'utf8');

/**
 * Load the worklet class with small stubs, so the real resampler runs in Node.
 * The worklet has no imports and only needs `sampleRate` and the two globals.
 */
function loadProcessor(contextRate) {
  const chunks = [];
  class AudioWorkletProcessorStub {
    constructor() {
      this.port = {
        postMessage: (message) => {
          if (message.type === 'chunk') chunks.push(message.pcm);
        },
        onmessage: null,
      };
    }
  }
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    `${source}\nreturn CaptureProcessor;`,
  );
  const Processor = factory(AudioWorkletProcessorStub, () => {}, contextRate);
  return { processor: new Processor({ processorOptions: { targetRate: 16000, chunkMs: 100 } }), chunks };
}

function feed(processor, frames, contextRate) {
  const block = 128;
  let done = 0;
  while (done < frames) {
    const channel = new Float32Array(block);
    for (let i = 0; i < block; i += 1) {
      channel[i] = Math.sin((2 * Math.PI * 440 * (done + i)) / contextRate) * 0.5;
    }
    processor.process([[channel]]);
    done += block;
  }
  return done;
}

test('48 kHz tab audio becomes 16 kHz audio, not 3x too much', () => {
  const { processor, chunks } = loadProcessor(48000);
  const frames = feed(processor, 4800, 48000); // 100 ms at 48 kHz
  const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const expected = (frames / 48000) * 16000;
  assert.ok(
    Math.abs(samples - expected) <= 40,
    `expected about ${expected} samples for ${frames} input frames, got ${samples}`,
  );
});

test('44.1 kHz tab audio is resampled to 16 kHz', () => {
  const { processor, chunks } = loadProcessor(44100);
  const frames = feed(processor, 4410, 44100); // 100 ms at 44.1 kHz
  const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const expected = (frames / 44100) * 16000;
  assert.ok(
    Math.abs(samples - expected) <= 40,
    `expected about ${expected} samples for ${frames} input frames, got ${samples}`,
  );
});

test('a 16 kHz tab is passed through at the same rate', () => {
  const { processor, chunks } = loadProcessor(16000);
  const frames = feed(processor, 1600, 16000); // 100 ms at 16 kHz
  const samples = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  // Only whole 100 ms chunks are posted, so the last partial chunk stays in
  // the buffer. The rate is what matters here.
  assert.ok(samples > 0, 'the worklet must emit audio');
  assert.ok(
    samples / frames > 0.9 && samples <= frames,
    `expected about ${frames} samples, got ${samples}`,
  );
});
