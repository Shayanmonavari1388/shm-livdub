#!/usr/bin/env node
/**
 * Chrome Native Messaging host.
 *
 * Chrome starts this file for a message and closes it afterwards, so the host
 * only controls the long running server: it starts it, reports it and stops it.
 * Framing is the Chrome standard: 4 byte length (little endian) + JSON.
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeDir, DEFAULT_PORT } from './server.js';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', 'bin', 'livdub-runtime.js');
const STATE = () => join(homeDir(), 'runtime.json');
export const HOST_NAME = 'com.shm.livdub_runtime';

async function readState() {
  try {
    return JSON.parse(await fs.readFile(STATE(), 'utf8'));
  } catch {
    return null;
  }
}

async function writeState(value) {
  await fs.mkdir(homeDir(), { recursive: true });
  await fs.writeFile(STATE(), JSON.stringify(value), { mode: 0o600 });
}

async function healthy(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`);
    return response.ok;
  } catch {
    return false;
  }
}

export async function status() {
  const state = await readState();
  if (!state) return { ok: true, running: false, port: DEFAULT_PORT };
  const running = await healthy(state.port);
  return { ok: true, running, port: state.port, pid: state.pid };
}

export async function startServer() {
  const current = await status();
  if (current.running) return current;
  const port = Number(process.env.LIVDUB_PORT) || DEFAULT_PORT;
  const child = spawn(process.execPath, [CLI, 'serve', '--quiet', '--port', String(port)], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  await writeState({ pid: child.pid, port, startedAt: Date.now() });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (await healthy(port)) return { ok: true, running: true, port, pid: child.pid };
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return { ok: false, running: false, port, error: 'runtime-start-timeout' };
}

export async function stopServer() {
  const state = await readState();
  if (!state || !state.pid) return { ok: true, running: false };
  try {
    process.kill(state.pid, 'SIGTERM');
  } catch {
    // already gone
  }
  await fs.rm(STATE(), { force: true });
  return { ok: true, running: false };
}

export async function handleMessage(message) {
  const type = message && message.type;
  if (type === 'status') return status();
  if (type === 'start') return startServer();
  if (type === 'stop') return stopServer();
  if (type === 'token') {
    try {
      const token = (await fs.readFile(join(homeDir(), 'token'), 'utf8')).trim();
      return { ok: true, token };
    } catch {
      return { ok: false, error: 'token-missing' };
    }
  }
  return { ok: false, error: 'unknown-message' };
}

/* ---------------- stdio framing (only when run by Chrome) ---------------- */

function send(message) {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  process.stdout.write(header);
  process.stdout.write(payload);
}

function isNativeRun() {
  return process.argv.includes('--chrome');
}

if (isNativeRun()) {
  const chunks = [];
  let expected = null;
  // Chrome closes stdin right after the message. Keep the process alive until
  // every reply is written, or the answer is lost.
  let pending = Promise.resolve();
  process.stdin.on('data', (chunk) => {
    pending = pending.then(async () => {
      chunks.push(chunk);
      let buffer = Buffer.concat(chunks);
      chunks.length = 0;
      for (;;) {
        if (expected === null) {
          if (buffer.length < 4) break;
          expected = buffer.readUInt32LE(0);
          buffer = buffer.subarray(4);
        }
        if (buffer.length < expected) break;
        const body = buffer.subarray(0, expected);
        buffer = buffer.subarray(expected);
        expected = null;
        let message = null;
        try {
          message = JSON.parse(body.toString('utf8'));
        } catch {
          message = null;
        }
        send(await handleMessage(message));
      }
      if (buffer.length) chunks.push(buffer);
    });
  });
  process.stdin.on('end', () => {
    pending.finally(() => process.exit(0));
  });
}
