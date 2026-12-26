import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WarmPool, WarmTranscriber, WarmTranslator, freePort, modelFilePath } from '../runtime/src/warm.js';
import {
  BENCH_TEXT_SOURCE,
  estimateSpeechMs,
  measuredFromBench,
  readBench,
  realtimeFactor,
  runBenchmark,
} from '../runtime/src/bench.js';

test('a free port is a real port on the loopback interface', async () => {
  const port = await freePort();
  assert.equal(typeof port, 'number');
  assert.ok(port > 1024 && port < 65536);
  const again = await freePort();
  assert.notEqual(again, 0);
});

test('a registry model name becomes a full path inside the models folder', () => {
  assert.equal(
    modelFilePath('/models', { id: 'qwen2.5-1.5b-instruct-q4', file: 'Qwen2.5-1.5B-Instruct-Q4_K_M.gguf' }),
    join('/models', 'qwen2.5-1.5b-instruct-q4', 'Qwen2.5-1.5B-Instruct-Q4_K_M.gguf'),
  );
  assert.equal(modelFilePath('/models', { id: 'x', file: '/elsewhere/a.bin' }), '/elsewhere/a.bin');
  assert.equal(modelFilePath('/models', null), null);
});

test('a model change stops the old warm engine', async () => {
  const pool = new WarmPool({ modelsDir: '/models' });
  const stopped = [];
  pool.translator = { model: join('/models', 'old', 'a.gguf'), stop: async () => stopped.push('translate') };
  pool.transcriber = { model: join('/models', 'stt', 'b.bin'), stop: async () => stopped.push('stt') };
  pool.setModels({
    translate: { id: 'new', file: 'a.gguf' },
    stt: { id: 'stt', file: 'b.bin' },
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(stopped, ['translate'], 'only the changed model must restart');
  assert.equal(pool.transcriber.model, join('/models', 'stt', 'b.bin'));
});

test('the pool reports why it skips warming on a small machine', async () => {
  const pool = new WarmPool({ modelsDir: '/models' });
  const models = {
    stt: { id: 'stt', file: 'b.bin', ramMb: 200000 },
    translate: { id: 'tr', file: 'a.gguf', ramMb: 200000 },
  };
  const before = process.env.LIVDUB_WARM_FORCE;
  delete process.env.LIVDUB_WARM_FORCE;
  try {
    const warm = await pool.warm(models, { stages: ['translate'] });
    assert.equal(warm.translator, null);
    assert.match(String(warm.reason), /warm-needs-/);
  } finally {
    if (before !== undefined) process.env.LIVDUB_WARM_FORCE = before;
  }
});

test('a warm engine request stops at once when the job is cancelled', async () => {
  const server = http.createServer(() => {
    // Never answer: the request hangs like a slow model pass.
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const transcriber = new WarmTranscriber({ program: null, model: 'm' });
    transcriber.engine = { ready: true, port, stop: async () => {} };
    const translator = new WarmTranslator({ program: null, model: 'm' });
    translator.engine = { ready: true, port, stop: async () => {} };
    const calls = [
      ['stt', (signal) => transcriber.transcribe(Buffer.from('RIFF'), { signal })],
      ['translate', (signal) => translator.complete('hello', { signal })],
    ];
    for (const [stage, run] of calls) {
      const controller = new AbortController();
      const started = Date.now();
      const pending = run(controller.signal);
      setTimeout(() => controller.abort(), 100);
      await assert.rejects(pending, (error) => {
        assert.ok(error.name === 'AbortError' || error.code === 'cancelled', `${stage}: ${error.message}`);
        return true;
      });
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 2000, `${stage} took ${elapsed} ms to stop`);
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the benchmark maths is the wall time divided by the audio time', () => {
  assert.equal(realtimeFactor(1500, 3000), 0.5);
  assert.equal(realtimeFactor(3000, 3000), 1);
  assert.equal(realtimeFactor(10, 0), null);
  // 12 words at 2.6 words per second is about 4.6 seconds of speech.
  assert.ok(estimateSpeechMs(BENCH_TEXT_SOURCE) > 4000);
  assert.equal(estimateSpeechMs(''), 0);
});

test('bench.json is read back and mapped per model', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-bench-'));
  const bench = {
    at: '2026-12-14T00:00:00.000Z',
    stt: { model: 'whisper-large-v3-turbo-q5', wallMs: 900, audioMs: 3000, rtf: 0.3 },
    translate: { model: 'qwen2.5-1.5b-instruct-q4', wallMs: 400, audioMs: 5000, rtf: 0.08 },
  };
  await fs.writeFile(join(dir, 'bench.json'), JSON.stringify(bench), 'utf8');
  const loaded = await readBench(dir);
  assert.equal(loaded.stt.model, 'whisper-large-v3-turbo-q5');
  const measured = measuredFromBench(loaded);
  assert.equal(measured['whisper-large-v3-turbo-q5'].rtf, 0.3);
  assert.equal(measured['qwen2.5-1.5b-instruct-q4'].stage, 'translate');
});

test('a benchmark with no installed models still writes a real file', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-bench-'));
  const result = await runBenchmark({ dir, engines: {}, models: {}, warm: false });
  assert.equal(result.stt, null);
  assert.equal(result.translate, null);
  const saved = await readBench(dir);
  assert.equal(saved.translate, null);
});
