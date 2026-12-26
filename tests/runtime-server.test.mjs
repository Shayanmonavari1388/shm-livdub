import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRuntimeServer } from '../runtime/src/server.js';

async function boot() {
  const home = await fs.mkdtemp(join(tmpdir(), 'livdub-home-'));
  process.env.LIVDUB_HOME = home;
  process.env.LIVDUB_MODELS = join(home, 'models');
  const runtime = await startRuntimeServer({ port: 0, dir: join(home, 'models') });
  const base = `http://127.0.0.1:${runtime.port}`;
  return { runtime, base, home };
}

test('the runtime pairs automatically for a Chrome extension page', async () => {
  const { runtime, base } = await boot();
  try {
    const denied = await fetch(`${base}/v1/pair/auto`, { method: 'POST' });
    assert.equal(denied.status, 403);

    const answer = await (
      await fetch(`${base}/v1/pair/auto`, {
        method: 'POST',
        headers: { origin: 'chrome-extension://abcdefghijklmnop' },
      })
    ).json();
    assert.equal(answer.ok, true);
    assert.equal(answer.token.length, 48);
    assert.equal(answer.automatic, true);
  } finally {
    runtime.server.close();
  }
});

test('the runtime answers health, pairs once and guards every data route', async () => {
  const { runtime, base } = await boot();
  try {
    const health = await (await fetch(`${base}/v1/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.name, 'Sh.M LiveDub Local Runtime');

    const denied = await fetch(`${base}/v1/hardware`);
    assert.equal(denied.status, 401);

    const wrong = await fetch(`${base}/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(wrong.status, 401);

    const code = runtime.pairingCode();
    const paired = await (
      await fetch(`${base}/v1/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      })
    ).json();
    assert.equal(paired.ok, true);
    assert.equal(paired.token.length, 48);

    const auth = { 'x-livdub-token': paired.token };
    const hardware = await (await fetch(`${base}/v1/hardware`, { headers: auth })).json();
    assert.equal(hardware.ok, true);
    assert.ok(hardware.hardware.cpu.threads > 0);
    assert.ok(Array.isArray(hardware.hardware.gpus));

    const models = await (await fetch(`${base}/v1/models`, { headers: auth })).json();
    assert.equal(models.ok, true);
    assert.ok(models.models.some((model) => model.id === 'whisper-large-v3'));
    assert.ok(models.models.some((model) => model.installable === false));

    const plans = await (
      await fetch(`${base}/v1/recommend?target=fa&source=en`, { headers: auth })
    ).json();
    assert.equal(plans.plans.length, 4);
    assert.equal(plans.plans[0].requestedProfile, 'auto');

    const catalogue = await (await fetch(`${base}/v1/catalogue`, { headers: auth })).json();
    assert.equal(catalogue.ok, true);
    assert.ok(catalogue.stages.stt.length >= 5);
    const sizes = catalogue.stages.stt.map((model) => model.downloadMb);
    assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b));
    assert.ok(catalogue.stages.stt.every((model) => model.sizeClass && model.qualityClass));

    const status = await (await fetch(`${base}/v1/status`, { headers: auth })).json();
    assert.equal(status.ready, false);
    assert.ok(status.missing.length > 0);

    const stt = await fetch(`${base}/v1/stt`, {
      method: 'POST',
      headers: auth,
      body: 'AAAA',
    });
    assert.equal(stt.status, 503);
  } finally {
    runtime.server.close();
  }
});

test('an unknown model fails the install job instead of downloading nothing silently', async () => {
  const { runtime, base } = await boot();
  try {
    const auth = { 'content-type': 'application/json', 'x-livdub-token': runtime.token };
    const started = await (
      await fetch(`${base}/v1/install`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ models: ['not-a-model'] }),
      })
    ).json();
    assert.equal(started.ok, true);

    let job = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      job = (await (await fetch(`${base}/v1/jobs/${started.job.id}`, { headers: auth })).json()).job;
      if (job.state !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(job.state, 'failed');
    assert.match(job.error, /unknown-model/);
  } finally {
    runtime.server.close();
  }
});

test('a second serve on the same port reports the running engine instead of crashing', async () => {
  const { runtime, home } = await boot();
  try {
    const output = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['runtime/bin/livdub-runtime.js', 'serve', '--port', String(runtime.port), '--quiet'], {
        env: { ...process.env, LIVDUB_HOME: home, LIVDUB_MODELS: join(home, 'models'), LIVDUB_NO_OPEN: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let text = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('serve-timeout'));
      }, 8000);
      child.stdout.on('data', (chunk) => {
        text += chunk;
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, text });
      });
    });
    assert.equal(output.code, 0);
    assert.match(output.text, /already running/);
  } finally {
    runtime.server.close();
  }
});

test('an expired pairing code cannot be reused', async () => {
  const { runtime, base } = await boot();
  try {
    const code = runtime.pairingCode();
    runtime.expirePairing();
    const response = await fetch(`${base}/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    assert.equal(response.status, 401);
  } finally {
    runtime.server.close();
  }
});
