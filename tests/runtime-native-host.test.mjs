import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Talk to the native host exactly like Chrome does: 4 byte length + JSON. */
function askHost(message, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['runtime/src/native-host.js', '--chrome'], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const payload = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length, 0);
    let out = Buffer.alloc(0);
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('host-timeout'));
    }, 5000);
    child.stdout.on('data', (chunk) => {
      out = Buffer.concat([out, chunk]);
      if (out.length >= 4) {
        const size = out.readUInt32LE(0);
        if (out.length >= 4 + size) {
          clearTimeout(timer);
          const body = JSON.parse(out.subarray(4, 4 + size).toString('utf8'));
          child.kill();
          resolve(body);
        }
      }
    });
    child.stderr.on('data', () => {});
    child.stdin.end(Buffer.concat([header, payload]));
  });
}

async function env() {
  const home = await fs.mkdtemp(join(tmpdir(), 'livdub-host-'));
  return { ...process.env, LIVDUB_HOME: home };
}

test('the native host answers a status message with the Chrome framing', async () => {
  const reply = await askHost({ type: 'status' }, await env());
  assert.equal(reply.ok, true);
  assert.equal(reply.running, false);
  assert.equal(typeof reply.port, 'number');
});

test('the native host rejects an unknown message instead of crashing', async () => {
  const reply = await askHost({ type: 'launch-missiles' }, await env());
  assert.equal(reply.ok, false);
  assert.equal(reply.error, 'unknown-message');
});

test('the token message reports a missing token before the first start', async () => {
  const reply = await askHost({ type: 'token' }, await env());
  assert.equal(reply.ok, false);
  assert.equal(reply.error, 'token-missing');
});
