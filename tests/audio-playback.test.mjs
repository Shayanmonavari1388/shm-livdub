import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'extension/audio/pcm-playback-worklet.js'), 'utf8');

/** Load the real playback worklet in Node with small stubs. */
function loadPlayback(processorOptions) {
  const messages = [];
  class AudioWorkletProcessorStub {
    constructor() {
      this.port = {
        postMessage: (message) => messages.push(message),
        onmessage: null,
      };
    }
  }
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    'sampleRate',
    `${source}\nreturn PlaybackProcessor;`,
  );
  const Processor = factory(AudioWorkletProcessorStub, () => {}, 48000);
  return { processor: new Processor({ processorOptions }), messages };
}

test('a large backlog is trimmed so the dub does not play late', () => {
  const { processor } = loadPlayback({ seconds: 30, jitterBufferMs: 220, maxDelayMs: 1200 });
  const limit = Math.floor(48000 * 1.2);
  processor.push(new Float32Array(48000 * 3)); // 3 seconds at once
  assert.ok(processor.filled <= limit, `kept ${processor.filled} of ${limit} samples`);
  assert.ok(processor.filled > 0, 'audio must still be available to play');
  assert.ok(processor.trimmed > 0, 'the trimmed samples are counted');
});

test('normal streaming below the limit is not trimmed', () => {
  const { processor } = loadPlayback({ seconds: 30, jitterBufferMs: 220, maxDelayMs: 1200 });
  processor.push(new Float32Array(4800)); // 100 ms
  assert.equal(processor.trimmed, 0);
  assert.equal(processor.filled, 4800);
});

test('the limit can change while playing', () => {
  const { processor } = loadPlayback({ seconds: 30, jitterBufferMs: 220, maxDelayMs: 1200 });
  processor.push(new Float32Array(48000));
  processor.port.onmessage({ data: { type: 'config', maxDelayMs: 500 } });
  processor.push(new Float32Array(48000));
  assert.ok(processor.filled <= Math.floor(48000 * 0.5) + 1);
});

test('stats report the trimmed time', () => {
  const { processor, messages } = loadPlayback({ maxDelayMs: 300 });
  processor.push(new Float32Array(48000));
  const out = [[new Float32Array(128)]];
  for (let i = 0; i < 400; i += 1) processor.process([], out);
  const stats = messages.filter((m) => m.type === 'stats').pop();
  assert.ok(stats, 'a stats message must be posted');
  assert.ok(stats.trimmedMs > 0);
  assert.ok(stats.bufferedMs <= 320, `buffered ${stats.bufferedMs} ms`);
});

test('the default pre-roll is short, so the first word starts quickly', () => {
  const { processor } = loadPlayback({});
  assert.ok(processor.preRoll <= Math.floor(48000 * 0.12), `pre-roll ${processor.preRoll} samples`);
  assert.ok(processor.maxDelayMs <= 700);
});

test('a backlog is played faster, so the delay falls without cuts', () => {
  const { processor } = loadPlayback({ jitterBufferMs: 100, maxDelayMs: 2000, rate: 1 });
  processor.push(new Float32Array(48000 * 0.6).fill(0.4)); // 600 ms arrive at once
  const out = [[new Float32Array(128)]];
  processor.process([], out);
  processor.process([], out);
  assert.ok(processor.rate > 1, 'the tempo must rise while audio is waiting');
  const before = processor.filled;
  for (let i = 0; i < 100; i += 1) processor.process([], out);
  const consumed = before - processor.filled;
  assert.ok(consumed > 100 * 128 * 1.03, `consumed only ${consumed} samples`);
  assert.equal(processor.trimmed, 0, 'a 600 ms backlog must not cut words');
});

test('after a gap the dub restarts with a short pre-roll', () => {
  const { processor } = loadPlayback({ jitterBufferMs: 220, maxDelayMs: 2000 });
  const preRoll = processor.preRoll;
  processor.push(new Float32Array(preRoll + 128));
  const out = [[new Float32Array(128)]];
  for (let i = 0; i < 200 && processor.underruns === 0; i += 1) processor.process([], out);
  assert.ok(processor.underruns > 0, 'the buffer must run dry first');
  assert.ok(processor.startAt < preRoll, 'the re-arm wait is shorter than the first one');
  processor.push(new Float32Array(5000).fill(0.4));
  processor.process([], out);
  assert.ok(out[0][0].some((v) => v !== 0), 'audio resumes with a small buffer');
});

test('clear drops everything, including the trimmed counter state', () => {
  const { processor } = loadPlayback({ maxDelayMs: 1200 });
  processor.push(new Float32Array(96000));
  processor.clear();
  assert.equal(processor.filled, 0);
  assert.equal(processor.playing, false);
});
