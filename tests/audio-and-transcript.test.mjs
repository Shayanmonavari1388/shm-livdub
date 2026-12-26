import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SilenceGate,
  StreamingResampler,
  base64ToInt16,
  floatToInt16,
  int16ToBase64,
  int16ToFloat32,
  rms,
} from '../extension/utils/audio-utils.js';
import { LineHistory, TranscriptBuffer } from '../extension/subtitle/transcript-buffer.js';

test('float to int16 clamps and scales', () => {
  const pcm = floatToInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
  assert.equal(pcm[0], 0);
  assert.equal(pcm[1], 32767);
  assert.equal(pcm[2], -32768);
  assert.equal(pcm[3], 32767);
  assert.equal(pcm[4], -32768);
  assert.equal(pcm[5], 16383);
});

test('int16 and base64 round trip', () => {
  const pcm = Int16Array.from([1, -2, 300, -400, 32767, -32768]);
  const encoded = int16ToBase64(pcm);
  const decoded = base64ToInt16(encoded);
  assert.deepEqual(Array.from(decoded), Array.from(pcm));
});

test('rms of silence is zero and of full scale is one', () => {
  assert.equal(rms(new Float32Array(100)), 0);
  const full = new Float32Array(100).fill(1);
  assert.ok(Math.abs(rms(full) - 1) < 1e-6);
});

test('resampler halves the sample count for 48k to 24k', () => {
  const resampler = new StreamingResampler(48000, 24000);
  const input = new Float32Array(4800).fill(0.5);
  const output = resampler.push(input);
  assert.ok(Math.abs(output.length - 2400) <= 2, `got ${output.length}`);
});

test('resampler keeps state across chunks', () => {
  const resampler = new StreamingResampler(32000, 16000);
  const first = resampler.push(new Float32Array(1600).fill(0.25));
  const second = resampler.push(new Float32Array(1600).fill(0.25));
  const total = first.length + second.length;
  assert.ok(total >= 1590 && total <= 1610, `total ${total}`);
  assert.ok(second.length > 700);
});

test('resampler passes through when rates match', () => {
  const resampler = new StreamingResampler(16000, 16000);
  const output = resampler.push(Float32Array.from([1, 2, 3]));
  assert.deepEqual(Array.from(output), [1, 2, 3]);
});

test('silence gate sends speech and holds after it stops', () => {
  const gate = new SilenceGate({ threshold: 0.01, holdMs: 500 });
  assert.equal(gate.shouldSend(0.001, 1000), false);
  assert.equal(gate.shouldSend(0.2, 1100), true);
  assert.equal(gate.shouldSend(0.001, 1400), true, 'inside hold window');
  assert.equal(gate.shouldSend(0.001, 1700), false, 'after hold window');
});

test('transcript buffer handles deltas and full snapshots', () => {
  const buffer = new TranscriptBuffer();
  assert.deepEqual(buffer.push('Hello'), { text: 'Hello', changed: true });
  assert.deepEqual(buffer.push(' world'), { text: 'Hello world', changed: true });
  assert.deepEqual(buffer.push('Hello world!'), { text: 'Hello world!', changed: true });
  assert.deepEqual(buffer.push('Hello world!'), { text: 'Hello world!', changed: false });
  buffer.reset();
  assert.equal(buffer.text, '');
});

test('line history keeps the last N lines', () => {
  const history = new LineHistory({ maxLines: 2 });
  history.commit('one');
  history.commit('two');
  history.commit('three');
  assert.deepEqual(history.lines, ['two', 'three']);
  history.setMaxLines(1);
  assert.deepEqual(history.lines, ['three']);
});

test('int16ToFloat32 normalises', () => {
  const floats = int16ToFloat32(Int16Array.from([32767, -32768, 0]));
  assert.ok(floats[0] > 0.999);
  assert.equal(floats[1], -1);
  assert.equal(floats[2], 0);
});
