import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'extension/background/service-worker.js'), 'utf8');

function startSessionBody() {
  const start = source.indexOf('async function startSession');
  const end = source.indexOf('async function stopSession');
  assert.ok(start > 0 && end > start, 'startSession not found');
  return source.slice(start, end);
}

test('a successful start does not overwrite the live state with connecting', () => {
  // The offscreen document reports "connecting" and then "live". A late write
  // in startSession used to replace "live" and the popup stayed on
  // "در حال اتصال" for the whole session.
  const body = startSessionBody();
  assert.ok(
    !/patchRuntime\(\{\s*state:\s*SESSION_STATE\.CONNECTING/.test(body),
    'startSession must not write the connecting state',
  );
});

test('a stale connecting state without an offscreen document is recovered', () => {
  const body = startSessionBody();
  assert.ok(/await hasOffscreen\(\)/.test(body), 'startSession must check the offscreen document');
  assert.ok(
    /state:\s*SESSION_STATE\.IDLE/.test(body),
    'startSession must reset a stale state to idle',
  );
});
