import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { t } from '../extension/core/i18n.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pages = [
  'extension/popup/popup.html',
  'extension/options/options.html',
].map((path) => readFileSync(join(root, path), 'utf8'));

const keys = new Set();
for (const html of pages) {
  for (const match of html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) {
    keys.add(match[1]);
  }
}

// The brand name stays the same in both languages.
const SHARED = new Set(['app.title']);

test('every UI string key exists in both languages', () => {
  assert.ok(keys.size > 60, `only ${keys.size} keys found`);
  for (const key of keys) {
    assert.notEqual(t(key, 'fa'), key, `missing Persian string for ${key}`);
    assert.notEqual(t(key, 'en'), key, `missing English string for ${key}`);
    if (!SHARED.has(key)) {
      assert.notEqual(t(key, 'fa'), t(key, 'en'), `fa and en are identical for ${key}`);
    }
  }
});
