import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startRuntimeServer } from '../runtime/src/server.js';
import { encodeWav, decodeWav } from '../runtime/src/audio.js';
import {
  splitSegments,
  mixDubTrack,
  writeMixedWavFile,
  normalizeSpeech,
  fitClip,
  toSrt,
  safeBaseName,
  uniquePath,
  dubVideo,
  extractAudio,
} from '../runtime/src/video.js';
import {
  readOnlineConfig,
  writeOnlineConfig,
  onlineSummary,
  missingOnlineParts,
  testOnlineConnection,
  OnlinePipeline,
} from '../runtime/src/online.js';
import { detectEngines } from '../runtime/src/engines.js';

const execFileAsync = promisify(execFile);

function tone(ms, sampleRate = 16000, amplitude = 0.4, frequency = 330) {
  const length = Math.round((ms / 1000) * sampleRate);
  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i += 1) {
    pcm[i] = Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * amplitude * 32767);
  }
  return pcm;
}

function silence(ms, sampleRate = 16000) {
  return new Int16Array(Math.round((ms / 1000) * sampleRate));
}

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Int16Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/* ----------------------------- pure helpers ----------------------------- */

test('audio segments break on a pause and never grow past the maximum', () => {
  const pcm = concat(tone(500), silence(800), tone(500));
  const segments = splitSegments(pcm, 16000);
  assert.equal(segments.length, 2);
  assert.ok(segments[0].startMs <= 60, `first start ${segments[0].startMs}`);
  assert.ok(segments[1].startMs >= 1200 && segments[1].startMs <= 1400, `second start ${segments[1].startMs}`);
  assert.ok(segments[0].pcm.length > 0 && segments[1].pcm.length > 0);

  const long = tone(3000);
  const chunks = splitSegments(long, 16000, { maxMs: 1000, padMs: 0 });
  assert.ok(chunks.length >= 3, `expected 3+ chunks, got ${chunks.length}`);
  assert.ok(chunks.every((item) => item.endMs - item.startMs <= 1050));

  // Quiet audio still reaches the recogniser as one segment.
  const quiet = splitSegments(silence(500), 16000);
  assert.equal(quiet.length, 1);
  assert.equal(quiet[0].pcm.length, 8000);
});

test('the dub mix puts each clip at its start time over the quiet original', () => {
  const original = new Int16Array(16000).fill(1000); // 1 second
  const clip = new Int16Array(4000).fill(16000); // 0.25 second at 16 kHz
  const mixed = mixDubTrack({
    original,
    originalRate: 16000,
    clips: [{ startMs: 250, pcm: clip, sampleRate: 16000 }],
    originalVolume: 0.1,
    dubVolume: 1,
  });
  assert.equal(mixed.sampleRate, 16000);
  assert.equal(mixed.pcm.length, 16000);
  // 250 ms = 4000 samples: before the clip only the quiet original.
  assert.ok(Math.abs(mixed.pcm[100] - 100) <= 2, `before clip ${mixed.pcm[100]}`);
  // Inside the clip the old voice is muted, so only the dub is heard.
  assert.equal(mixed.pcm[5000], 16000, `inside clip ${mixed.pcm[5000]}`);
  // Right after the clip the original fades back in over 100 ms.
  assert.ok(mixed.pcm[8000] < 100 && mixed.pcm[8400] > 0, `fade after clip ${mixed.pcm[8000]}`);

  // A clip from 22050 Hz is resampled and can extend the track.
  const long = mixDubTrack({
    original: new Int16Array(1000),
    originalRate: 16000,
    clips: [{ startMs: 900, pcm: new Int16Array(22050).fill(8000), sampleRate: 22050 }],
  });
  assert.ok(long.pcm.length > 16000 + 1000, 'dub tail must not be cut');
});

test('clips are levelled, fitted to their window and the mix never clips', () => {
  // A quiet clip is lifted to the target loudness, a loud one is turned down.
  const quiet = tone(500, 16000, 0.08);
  const levelled = normalizeSpeech(quiet);
  const rms = (pcm) => {
    let sum = 0;
    for (let i = 0; i < pcm.length; i += 1) {
      const value = pcm[i] / 32768;
      sum += value * value;
    }
    return Math.sqrt(sum / pcm.length);
  };
  assert.ok(Math.abs(rms(levelled) - 0.13) < 0.02, `levelled rms ${rms(levelled)}`);
  let loudPeak = 0;
  const loud = normalizeSpeech(tone(500, 16000, 0.98));
  for (let i = 0; i < loud.length; i += 1) loudPeak = Math.max(loudPeak, Math.abs(loud[i]));
  assert.ok(loudPeak <= Math.ceil(0.9 * 32768), `loud peak ${loudPeak}`);

  // A clip longer than its window is cut and fades out at the end.
  const long = tone(1000, 16000, 0.4);
  const fitted = fitClip(long, 16000, 300);
  assert.equal(fitted.length, 4800);
  assert.ok(Math.abs(fitted[fitted.length - 1]) < Math.abs(fitted[1000]));
  assert.equal(fitClip(long, 16000, 2000), long);

  // A loud original under a loud clip: the original is muted and the peak
  // stays below full scale instead of clipping.
  const original = new Int16Array(16000).fill(32767);
  const clip = new Int16Array(4000).fill(Math.ceil(0.9 * 32768) - 1);
  const mixed = mixDubTrack({
    original,
    originalRate: 16000,
    clips: [{ startMs: 250, pcm: clip, sampleRate: 16000 }],
    originalVolume: 0.12,
  });
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < mixed.pcm.length; i += 1) {
    peak = Math.max(peak, Math.abs(mixed.pcm[i]));
    if (Math.abs(mixed.pcm[i]) >= 32767) clipped += 1;
  }
  assert.equal(clipped, 0);
  assert.ok(peak > 28000 && peak <= 32000, `mix peak ${peak}`);
  assert.ok(Math.abs(mixed.pcm[100]) <= 4000, `gap original ${mixed.pcm[100]}`);
});

test('the subtitle file carries both lines with real timestamps', () => {
  const srt = toSrt([
    { startMs: 0, endMs: 1500, source: 'Hello', target: 'سلام' },
    { startMs: 2000, endMs: 2500, source: 'Bye', target: 'خداحافظ' },
  ]);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:01,500\nHello\nسلام\n\n2\n00:00:02,000 --> 00:00:02,500\nBye\nخداحافظ\n$/);
  assert.equal(toSrt([]), '');
});

test('output names are safe and never overwrite an earlier video', async () => {
  assert.equal(safeBaseName('My Movie (2026).mp4'), 'My Movie (2026)');
  assert.equal(safeBaseName('../../etc/passwd'), '.._.._etc_passwd');
  assert.equal(safeBaseName('فیلم تست.mkv'), 'فیلم تست');

  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-names-'));
  const first = await uniquePath(dir, 'clip-dubbed');
  assert.equal(first, join(dir, 'clip-dubbed.mp4'));
  await fs.writeFile(first, 'x');
  const second = await uniquePath(dir, 'clip-dubbed');
  assert.equal(second, join(dir, 'clip-dubbed-2.mp4'));
  await fs.rm(dir, { recursive: true, force: true });
});

/* ----------------------------- online config ---------------------------- */

test('the online config validates the address, masks the key and keeps a saved key', async () => {
  const home = await fs.mkdtemp(join(tmpdir(), 'livdub-online-'));
  try {
    assert.equal(onlineSummary(await readOnlineConfig(home)).configured, false);
    await assert.rejects(writeOnlineConfig(home, { baseUrl: 'ftp://example.com' }), /bad-base-url/);
    await assert.rejects(writeOnlineConfig(home, { baseUrl: 'not a url' }), /bad-base-url/);

    const saved = await writeOnlineConfig(home, {
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'sk-secret-1234567890',
      sttModel: 'whisper-1',
      chatModel: 'gpt-4o-mini',
      ttsModel: 'tts-1',
      voice: 'alloy',
    });
    assert.equal(saved.baseUrl, 'https://api.example.com/v1');
    const summary = onlineSummary(saved);
    assert.equal(summary.configured, true);
    assert.equal(summary.hasKey, true);
    assert.ok(!JSON.stringify(summary).includes('sk-secret-1234567890'));
    assert.equal(summary.keyHint, 'sk-s…7890');

    // Saving without a key keeps the old key.
    const updated = await writeOnlineConfig(home, { apiKey: '', chatModel: 'gpt-4o' });
    assert.equal(updated.apiKey, 'sk-secret-1234567890');
    assert.equal(updated.chatModel, 'gpt-4o');
    const mode = (await fs.stat(join(home, 'online.json'))).mode & 0o777;
    assert.equal(mode, 0o600);

    const cleared = await writeOnlineConfig(home, { clearKey: true });
    assert.equal(cleared.apiKey, '');
    assert.deepEqual(missingOnlineParts(cleared).includes('apiKey'), true);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

/** Fake OpenAI-compatible service for the online path. */
async function startFakeOpenai() {
  const calls = [];
  const spoken = encodeWav(tone(300, 22050), 22050);
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    calls.push({ url: req.url, method: req.method, auth: req.headers.authorization, body });
    if (req.headers.authorization !== 'Bearer test-key') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'bad key' }));
      return;
    }
    if (req.url === '/v1/models' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'whisper-1' }, { id: 'gpt-4o-mini' }, { id: 'tts-1' }] }));
      return;
    }
    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
      assert.match(String(req.headers['content-type']), /multipart\/form-data/);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: 'Hello world.' }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const payload = JSON.parse(body.toString('utf8'));
      assert.equal(payload.model, 'gpt-4o-mini');
      assert.equal(payload.temperature, 0);
      assert.ok(payload.messages.some((message) => message.content === 'Hello world.'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'سلام دنیا.' } }] }));
      return;
    }
    if (req.url === '/v1/audio/speech' && req.method === 'POST') {
      const payload = JSON.parse(body.toString('utf8'));
      assert.equal(payload.voice, 'alloy');
      assert.equal(payload.model, 'tts-1');
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end(spoken);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('the online pipeline speaks to the OpenAI-compatible routes and returns a dubbed segment', async () => {
  const fake = await startFakeOpenai();
  try {
    const config = {
      baseUrl: fake.baseUrl,
      apiKey: 'test-key',
      sttModel: 'whisper-1',
      chatModel: 'gpt-4o-mini',
      ttsModel: 'tts-1',
      voice: 'alloy',
    };
    const tested = await testOnlineConnection(config);
    assert.equal(tested.ok, true);
    assert.equal(tested.models, 3);
    // A wrong address can answer 200 with a web page; that must not count as ok.
    await assert.rejects(
      testOnlineConnection(config, {
        fetchImpl: async () => new Response('<html>Welcome</html>', { status: 200 }),
      }),
      /online-test-failed:unexpected-response/,
    );

    const pipeline = new OnlinePipeline(config, { sourceLang: 'en', targetLang: 'fa' });
    const stages = [];
    const result = await pipeline.processSegment(tone(400), { onStage: (stage) => stages.push(stage) });
    assert.deepEqual(stages, ['stt', 'translate', 'tts']);
    assert.equal(result.sourceText, 'Hello world.');
    assert.equal(result.targetText, 'سلام دنیا.');
    assert.ok(result.pcm.length > 0);
    assert.equal(result.sampleRate, 22050);
    assert.deepEqual(result.paths, { stt: 'online', translate: 'online', tts: 'online' });

    // The speech upload really carried a WAV file, the model and the language.
    const sttCall = fake.calls.find((call) => call.url === '/v1/audio/transcriptions');
    const sttBody = sttCall.body.toString('latin1');
    assert.match(sttBody, /filename="audio\.wav"/);
    assert.match(sttBody, /whisper-1/);
    assert.match(sttBody, /name="language"/);

    // A wrong key fails with the HTTP status, not silence.
    await assert.rejects(
      new OnlinePipeline({ ...config, apiKey: 'wrong' }).processSegment(tone(200)),
      /stt-failed:401/,
    );
    await assert.rejects(testOnlineConnection({ ...config, apiKey: 'wrong' }), /online-test-failed:401/);
  } finally {
    await fake.close();
  }
});

function hangUntilAborted(signal) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener('abort', fail, { once: true });
  });
}

test('the online pipeline stops at once when the job is cancelled in any stage', async () => {
  const config = {
    baseUrl: 'http://online.test/v1',
    apiKey: 'k',
    sttModel: 'w',
    chatModel: 'c',
    ttsModel: 't',
    voice: 'alloy',
  };
  const spoken = encodeWav(tone(300, 22050), 22050);
  const answer = {
    stt: () =>
      new Response(JSON.stringify({ text: 'Hello world.' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    translate: () =>
      new Response(JSON.stringify({ choices: [{ message: { content: 'سلام دنیا.' } }] }), { status: 200 }),
    tts: () => new Response(spoken, { status: 200 }),
  };
  for (const stage of ['stt', 'translate', 'tts']) {
    const stages = [];
    const controller = new AbortController();
    const fetchImpl = async (url, options) => {
      const name = url.endsWith('/audio/transcriptions')
        ? 'stt'
        : url.endsWith('/chat/completions')
          ? 'translate'
          : 'tts';
      if (name === stage) return hangUntilAborted(options.signal);
      return answer[name]();
    };
    const pipeline = new OnlinePipeline(config, { sourceLang: 'en', targetLang: 'fa', fetchImpl });
    const started = Date.now();
    const pending = pipeline.processSegment(tone(400), {
      onStage: (name) => {
        stages.push(name);
        if (name === stage) setTimeout(() => controller.abort(), 80);
      },
      signal: controller.signal,
    });
    await assert.rejects(pending, (error) => {
      assert.equal(error.code, 'cancelled', `${stage}: ${error.message}`);
      return true;
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1500, `${stage} took ${elapsed} ms to stop`);
    assert.equal(stages[stages.length - 1], stage, `${stage} must not move to the next stage`);
  }
});

/* --------------------------- server video routes ------------------------- */

async function bootServer() {
  const home = await fs.mkdtemp(join(tmpdir(), 'livdub-video-srv-'));
  process.env.LIVDUB_HOME = home;
  process.env.LIVDUB_MODELS = join(home, 'models');
  process.env.LIVDUB_NO_OPEN = '1';
  const runtime = await startRuntimeServer({
    port: 0,
    dir: join(home, 'models'),
    outputDir: join(home, 'output'),
  });
  return { runtime, home, base: `http://127.0.0.1:${runtime.port}` };
}

async function findFfmpeg() {
  const dirs = [process.env.LIVDUB_TEST_BIN, process.env.LIVDUB_MODELS_BIN].filter(Boolean);
  try {
    const engines = await detectEngines({ binDirs: dirs });
    return engines.ffmpeg.available ? engines.ffmpeg.path : null;
  } catch {
    return null;
  }
}

test('the video endpoints guard data and store the online settings safely', async () => {
  const { runtime, home, base } = await bootServer();
  const fake = await startFakeOpenai();
  try {
    assert.equal((await fetch(`${base}/v1/video/info`)).status, 401);
    assert.equal((await fetch(`${base}/v1/video/dub`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${base}/v1/video/outputs`)).status, 401);

    const auth = { 'content-type': 'application/json', 'x-livdub-token': runtime.token };
    const info = await (await fetch(`${base}/v1/video/info`, { headers: auth })).json();
    assert.equal(info.ok, true);
    assert.equal(typeof info.ffmpeg, 'boolean');
    assert.equal(info.online.configured, false);
    assert.equal(info.outputDir, join(home, 'output'));

    const partial = await fetch(`${base}/v1/video/online`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ baseUrl: 'ftp://bad' }),
    });
    assert.equal(partial.status, 400);

    const saved = await (
      await fetch(`${base}/v1/video/online`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          baseUrl: fake.baseUrl,
          apiKey: 'test-key',
          sttModel: 'whisper-1',
          chatModel: 'gpt-4o-mini',
          ttsModel: 'tts-1',
          voice: 'alloy',
        }),
      })
    ).json();
    assert.equal(saved.ok, true);
    assert.equal(saved.online.hasKey, true);
    assert.ok(!JSON.stringify(saved).includes('test-key'));

    const infoAfter = await (await fetch(`${base}/v1/video/info`, { headers: auth })).json();
    assert.ok(!JSON.stringify(infoAfter).includes('test-key'));
    assert.equal(infoAfter.online.baseUrl, fake.baseUrl);
    assert.equal(infoAfter.online.configured, true);

    const tested = await (
      await fetch(`${base}/v1/video/online/test`, { method: 'POST', headers: auth, body: '{}' })
    ).json();
    assert.equal(tested.ok, true);
    assert.equal(tested.models, 3);

    const listed = await (await fetch(`${base}/v1/video/outputs`, { headers: auth })).json();
    assert.deepEqual(listed.outputs, []);

    // Saved files can be listed, read and removed; bad names are refused.
    const outputDir = join(home, 'output');
    await fs.mkdir(outputDir, { recursive: true });
    await fs.writeFile(join(outputDir, 'sample-dubbed.mp4'), Buffer.from('fake-mp4-bytes'));
    await fs.writeFile(join(outputDir, 'sample-dubbed.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHello\nسلام\n');

    const outputs = await (await fetch(`${base}/v1/video/outputs`, { headers: auth })).json();
    assert.equal(outputs.outputs.length, 1);
    assert.equal(outputs.outputs[0].name, 'sample-dubbed.mp4');
    assert.equal(outputs.outputs[0].srt, 'sample-dubbed.srt');

    const file = await fetch(`${base}/v1/video/output?name=sample-dubbed.mp4`, { headers: auth });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'video/mp4');
    assert.equal(Buffer.from(await file.arrayBuffer()).toString(), 'fake-mp4-bytes');

    const srt = await fetch(`${base}/v1/video/output?name=sample-dubbed.srt`, { headers: auth });
    assert.match(await srt.text(), /سلام/);

    for (const bad of ['../token', '..%2Ftoken', 'folder%2Ffile.mp4', 'x.exe']) {
      const response = await fetch(`${base}/v1/video/output?name=${bad}`, { headers: auth });
      assert.ok([400, 404].includes(response.status), `${bad} answered ${response.status}`);
    }

    const removed = await fetch(`${base}/v1/video/output?name=sample-dubbed.mp4`, {
      method: 'DELETE',
      headers: auth,
    });
    assert.equal(removed.status, 200);
    const afterDelete = await (await fetch(`${base}/v1/video/outputs`, { headers: auth })).json();
    assert.equal(afterDelete.outputs.length, 0);
    assert.equal(
      await fs.stat(join(outputDir, 'sample-dubbed.srt')).then(() => true).catch(() => false),
      false,
    );
  } finally {
    await fake.close();
    runtime.server.close();
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('a video upload is dubbed through the online route, saved and downloadable', async (t) => {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) {
    t.skip('ffmpeg is not available on this machine');
    return;
  }
  const { runtime, home, base } = await bootServer();
  const fake = await startFakeOpenai();
  try {
    // The server finds ffmpeg through <models>/bin (or PATH).
    const binDir = join(home, 'models', 'bin');
    if (!ffmpeg.startsWith(binDir)) {
      await fs.mkdir(binDir, { recursive: true });
      await fs.symlink(ffmpeg, join(binDir, 'ffmpeg')).catch(() => {});
    }

    const auth = { 'content-type': 'application/json', 'x-livdub-token': runtime.token };
    await fetch(`${base}/v1/video/online`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        baseUrl: fake.baseUrl,
        apiKey: 'test-key',
        sttModel: 'whisper-1',
        chatModel: 'gpt-4o-mini',
        ttsModel: 'tts-1',
        voice: 'alloy',
      }),
    });

    // Build a real 2 second video with a tone, using ffmpeg itself.
    const source = join(home, 'input clip.mp4');
    await execFileAsync(ffmpeg, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=blue:s=160x120:d=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=2',
      '-shortest',
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      source,
    ]);
    const bytes = await fs.readFile(source);

    const uploaded = await fetch(`${base}/v1/video/dub?name=${encodeURIComponent('input clip.mp4')}&mode=online&target=fa`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-livdub-token': runtime.token },
      body: bytes,
    });
    assert.equal(uploaded.status, 202);
    const { job } = await uploaded.json();

    let state = null;
    for (let attempt = 0; attempt < 240; attempt += 1) {
      state = (await (await fetch(`${base}/v1/jobs/${job.id}`, { headers: auth })).json()).job;
      if (['done', 'failed', 'cancelled'].includes(state.state)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(state.state, 'done', `job failed: ${state.error}`);
    assert.equal(state.result.outputName, 'input clip-dubbed.mp4');
    assert.equal(state.result.mode, 'online');
    assert.ok(state.result.segments >= 1);
    assert.ok(state.result.lines.some((line) => line.target === 'سلام دنیا.'));
    assert.ok(state.result.bytes > 1000);

    // Output really is a playable video with an audio track.
    const outputFile = join(home, 'output', state.result.outputName);
    const probe = await execFileAsync(ffmpeg, ['-hide_banner', '-i', outputFile, '-f', 'null', '-']);
    const probeText = `${probe.stdout}${probe.stderr}`;
    assert.match(probeText, /Video: mpeg4/);
    assert.match(probeText, /Audio: aac/);

    // The subtitle file sits next to it with both lines.
    const srtText = await fs.readFile(join(home, 'output', state.result.srtName), 'utf8');
    assert.match(srtText, /Hello world\./);
    assert.match(srtText, /سلام دنیا\./);

    // The upload temp file is gone; the result can be downloaded through HTTP.
    const uploads = await fs.readdir(join(home, 'uploads')).catch(() => []);
    assert.equal(uploads.length, 0);

    const download = await fetch(`${base}/v1/video/output?name=${encodeURIComponent(state.result.outputName)}`, {
      headers: { 'x-livdub-token': runtime.token },
    });
    assert.equal(download.status, 200);
    const downloaded = Buffer.from(await download.arrayBuffer());
    assert.equal(downloaded.length, state.result.bytes);
    assert.equal(downloaded.subarray(4, 8).toString('ascii'), 'ftyp');

    // A second upload with the same name gets its own file.
    const second = await fetch(`${base}/v1/video/dub?name=${encodeURIComponent('input clip.mp4')}&mode=online`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-livdub-token': runtime.token },
      body: bytes,
    });
    assert.equal(second.status, 202);
    const secondJob = (await second.json()).job;
    let secondState = null;
    for (let attempt = 0; attempt < 240; attempt += 1) {
      secondState = (await (await fetch(`${base}/v1/jobs/${secondJob.id}`, { headers: auth })).json()).job;
      if (['done', 'failed', 'cancelled'].includes(secondState.state)) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(secondState.state, 'done', `second job failed: ${secondState.error}`);
    assert.equal(secondState.result.outputName, 'input clip-dubbed-2.mp4');
  } finally {
    await fake.close();
    runtime.server.close();
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
});

test('dubVideo reports a missing ffmpeg instead of writing an empty file', async () => {
  await assert.rejects(
    dubVideo({ inputPath: '/tmp/none.mp4', outputDir: '/tmp', ffmpegPath: null, pipeline: { processSegment() {} } }),
    /ffmpeg-missing/,
  );
});

test('extracting audio from a real video yields a 16 kHz mono WAV', async (t) => {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) {
    t.skip('ffmpeg is not available on this machine');
    return;
  }
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-extract-'));
  try {
    const video = join(dir, 'clip.mp4');
    await execFileAsync(ffmpeg, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=64x64:d=1',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=1',
      '-shortest',
      '-c:v',
      'mpeg4',
      '-c:a',
      'aac',
      video,
    ]);
    const wavPath = join(dir, 'out.wav');
    await extractAudio(ffmpeg, video, wavPath);
    const wav = await fs.readFile(wavPath);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(24), 16000); // sample rate
    assert.equal(wav.readUInt16LE(22), 1); // mono
    assert.ok(wav.length > 44 + 10000, 'audio data is missing');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

/* ------------------- long videos: memory and speed ---------------------- */

test('the streaming WAV writer matches the in-memory mix exactly', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-mix-'));
  try {
    const original = concat(tone(1200, 16000, 0.3, 220), silence(300), tone(900, 16000, 0.2, 440));
    const clips = [
      { startMs: 200, pcm: tone(500, 22050, 0.5, 330), sampleRate: 22050 },
      { startMs: 1000, pcm: tone(700, 16000, 0.7, 550), sampleRate: 16000 },
    ];
    const expected = mixDubTrack({ original, originalRate: 16000, clips, originalVolume: 0.12 });
    const file = join(dir, 'mix.wav');
    await writeMixedWavFile(file, { original, originalRate: 16000, clips, originalVolume: 0.12 });
    const written = decodeWav(await fs.readFile(file));
    assert.equal(written.sampleRate, expected.sampleRate);
    assert.equal(written.pcm.length, expected.pcm.length);
    for (let i = 0; i < expected.pcm.length; i += 1) {
      assert.equal(written.pcm[i], expected.pcm[i], `sample ${i}`);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function toneVideo(ffmpeg, file, segments) {
  const rate = 16000;
  const parts = [];
  for (let i = 0; i < segments; i += 1) parts.push(tone(600, rate, 0.4, 300 + i * 10), silence(900, rate));
  const wav = join(file.replace(/\.mp4$/, '.wav'));
  await fs.writeFile(wav, encodeWav(concat(...parts), rate));
  const seconds = (parts.reduce((sum, part) => sum + part.length, 0) / rate).toFixed(2);
  await execFileAsync(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=black:s=64x64:r=5:d=${seconds}`,
    '-i', wav, '-shortest', '-c:v', 'mpeg4', '-c:a', 'aac', file,
  ]);
  return file;
}

test('a long video reloads the warm engines only when their memory grows', async (t) => {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) {
    t.skip('ffmpeg is not available on this machine');
    return;
  }
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-long-'));
  try {
    const input = await toneVideo(ffmpeg, join(dir, 'long.mp4'), 12);
    const makePipeline = (memoryMb) => {
      const calls = { recycles: 0 };
      return {
        calls,
        processSegment: async (pcm) => ({
          sourceText: 'line',
          targetText: 'خط',
          pcm: tone(300, 16000),
          sampleRate: 16000,
        }),
        recycleWarm: async () => {
          calls.recycles += 1;
        },
        warmMemoryMb: () => ({ sttMb: memoryMb / 2, translateMb: memoryMb / 2, totalMb: memoryMb }),
      };
    };
    const quiet = makePipeline(500);
    const low = await dubVideo({
      inputPath: input,
      outputPath: join(dir, 'low.mp4'),
      ffmpegPath: ffmpeg,
      pipeline: quiet,
      warmMemoryLimitMb: 2000,
    });
    assert.equal(low.segments, 12);
    assert.equal(quiet.calls.recycles, 0, 'low memory must not reload the engines');

    const busy = makePipeline(5000);
    await dubVideo({
      inputPath: input,
      outputPath: join(dir, 'high.mp4'),
      ffmpegPath: ffmpeg,
      pipeline: busy,
      warmMemoryLimitMb: 2000,
    });
    assert.equal(busy.calls.recycles, 11, 'each finished segment above the limit reloads once');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('online segments run together and still come out in video order', async (t) => {
  const ffmpeg = await findFfmpeg();
  if (!ffmpeg) {
    t.skip('ffmpeg is not available on this machine');
    return;
  }
  const dir = await fs.mkdtemp(join(tmpdir(), 'livdub-par-'));
  try {
    const input = await toneVideo(ffmpeg, join(dir, 'long.mp4'), 12);
    let active = 0;
    let maxActive = 0;
    let count = 0;
    const pipeline = {
      processSegment: async () => {
        const index = count;
        count += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 120));
        active -= 1;
        return {
          sourceText: `line ${index + 1}`,
          targetText: `خط ${index + 1}`,
          pcm: tone(200, 16000),
          sampleRate: 16000,
        };
      },
    };
    const result = await dubVideo({
      inputPath: input,
      outputPath: join(dir, 'parallel.mp4'),
      ffmpegPath: ffmpeg,
      pipeline,
      mode: 'online',
    });
    assert.equal(result.segments, 12);
    assert.ok(maxActive >= 2, `expected parallel work, max active was ${maxActive}`);
    assert.deepEqual(
      result.lines.map((line) => line.source),
      Array.from({ length: 12 }, (_, index) => `line ${index + 1}`),
    );
    assert.deepEqual(
      result.lines.map((line) => line.target),
      Array.from({ length: 12 }, (_, index) => `خط ${index + 1}`),
    );
    for (let i = 1; i < result.lines.length; i += 1) {
      assert.ok(result.lines[i].startMs > result.lines[i - 1].startMs, `line ${i} is out of order`);
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('the online pipeline dubs with Gemini using only a key', async () => {
  const calls = [];
  const pcmBytes = Buffer.alloc(4800);
  for (let i = 0; i < pcmBytes.length; i += 2) pcmBytes.writeInt16LE(1000, i);
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), body: options.body ? JSON.parse(options.body) : null });
    if (String(url).includes('/models?key=')) {
      return new Response(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const body = JSON.parse(options.body);
    let parts;
    if (body.generationConfig && body.generationConfig.responseModalities) {
      parts = [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcmBytes.toString('base64') } }];
    } else if (body.contents[0].parts[0].inlineData) {
      parts = [{ text: 'Hello world.' }];
    } else {
      parts = [{ text: 'سلام دنیا.' }];
    }
    return new Response(JSON.stringify({ candidates: [{ content: { parts } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const config = { provider: 'gemini', baseUrl: '', apiKey: 'test-key' };
  assert.deepEqual(missingOnlineParts(config), []);
  const tested = await testOnlineConnection(config, { fetchImpl });
  assert.equal(tested.provider, 'gemini');
  const pipeline = new OnlinePipeline(config, { sourceLang: 'en', targetLang: 'fa', fetchImpl });
  const result = await pipeline.processSegment(tone(400));
  assert.equal(result.sourceText, 'Hello world.');
  assert.equal(result.targetText, 'سلام دنیا.');
  assert.equal(result.sampleRate, 24000);
  assert.ok(result.pcm.length > 0);
  const generateCalls = calls.filter((call) => call.url.includes(':generateContent'));
  assert.equal(generateCalls.length, 3);
  assert.ok(generateCalls.every((call) => call.url.includes('generativelanguage.googleapis.com/v1beta/')));
});
