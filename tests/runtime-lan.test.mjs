import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRuntimeServer } from '../runtime/src/server.js';

function lanIp() {
  return Object.values(networkInterfaces())
    .flat()
    .find((item) => item && item.family === 'IPv4' && !item.internal);
}

async function boot(host) {
  const home = mkdtempSync(join(tmpdir(), 'livdub-lan-'));
  process.env.LIVDUB_HOME = home;
  process.env.LIVDUB_MODELS = join(home, 'models');
  const runtime = await startRuntimeServer({ port: 0, dir: join(home, 'models'), host });
  return { runtime, home };
}

test('the local runtime stays on 127.0.0.1 by default', async () => {
  const { runtime } = await boot(undefined);
  try {
    assert.equal(runtime.server.address().address, '127.0.0.1');
    const status = await (
      await fetch(`http://127.0.0.1:${runtime.port}/v1/status`, {
        headers: { 'x-livdub-token': runtime.token },
      })
    ).json();
    assert.equal(status.lan, false);
    assert.deepEqual(status.addresses, []);
  } finally {
    runtime.server.close();
  }
});

test('LAN mode serves the phone on Wi-Fi and still needs token and code', async () => {
  const ip = lanIp();
  assert.ok(ip, 'this machine has no LAN address');
  const { runtime } = await boot('0.0.0.0');
  const base = `http://${ip.address}:${runtime.port}`;
  try {
    assert.equal(runtime.server.address().address, '0.0.0.0');

    const health = await (await fetch(`${base}/v1/health`)).json();
    assert.equal(health.ok, true);

    const denied = await fetch(`${base}/v1/status`);
    assert.equal(denied.status, 401);

    // Automatic pairing is refused when the request comes from another device,
    // even with a Chrome extension origin header.
    const auto = await fetch(`${base}/v1/pair/auto`, {
      method: 'POST',
      headers: { origin: 'chrome-extension://abcdefghijklmnop' },
    });
    assert.equal(auto.status, 403);

    const paired = await (
      await fetch(`${base}/v1/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: runtime.pairingCode() }),
      })
    ).json();
    assert.equal(paired.ok, true);
    assert.equal(paired.token.length, 48);

    const status = await (
      await fetch(`${base}/v1/status`, { headers: { 'x-livdub-token': paired.token } })
    ).json();
    assert.equal(status.ok, true);
    assert.equal(status.lan, true);
    assert.ok(status.addresses.includes(base), `addresses: ${status.addresses.join(', ')}`);

    // The Android app page has this fixed origin, so CORS must allow it.
    const cors = await fetch(`${base}/v1/status`, {
      headers: { origin: 'https://livdub.local', 'x-livdub-token': paired.token },
    });
    assert.equal(cors.headers.get('access-control-allow-origin'), 'https://livdub.local');
    const preflight = await fetch(`${base}/v1/status`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://livdub.local',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'x-livdub-token',
      },
    });
    assert.equal(preflight.status, 204);

    const foreign = await fetch(`${base}/v1/status`, {
      headers: { origin: 'https://evil.example.com', 'x-livdub-token': paired.token },
    });
    assert.equal(foreign.headers.get('access-control-allow-origin'), 'null');
  } finally {
    runtime.server.close();
  }
});

test('LAN clients cannot guess the pairing code without a limit', async () => {
  const ip = lanIp();
  assert.ok(ip, 'this machine has no LAN address');
  const { runtime } = await boot('0.0.0.0');
  const base = `http://${ip.address}:${runtime.port}`;
  try {
    for (let i = 0; i < 20; i += 1) {
      const attempt = await fetch(`${base}/v1/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: '000000' }),
      });
      assert.equal(attempt.status, 401, `attempt ${i + 1}`);
    }
    const blocked = await fetch(`${base}/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: runtime.pairingCode() }),
    });
    assert.equal(blocked.status, 429);
  } finally {
    runtime.server.close();
  }
});
