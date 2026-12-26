import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = join(root, 'extension');
const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

test('manifest is a valid MV3 manifest', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.version.match(/^\d+\.\d+\.\d+$/));
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.background.service_worker);
  assert.ok(manifest.permissions.includes('tabCapture'));
  assert.ok(manifest.permissions.includes('offscreen'));
  assert.ok(manifest.permissions.includes('storage'));
  assert.equal(manifest.default_locale, undefined, 'no _locales folder is shipped');
  assert.ok(!manifest.permissions.includes('tabs'), 'tabs permission is not needed');
  assert.ok(!manifest.permissions.includes('<all_urls>'));
});

test('every file referenced by the manifest exists', () => {
  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    ...manifest.content_scripts.flatMap((script) => script.js),
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ];
  for (const path of referenced) {
    assert.ok(existsSync(join(extensionDir, path)), `missing ${path}`);
  }
});

test('no remote code, no eval, no inline script handlers', () => {
  const files = walk(extensionDir).filter((file) => file.endsWith('.js'));
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    assert.ok(!/\beval\s*\(/.test(source), `eval found in ${file}`);
    assert.ok(!/new\s+Function\s*\(/.test(source), `new Function found in ${file}`);
    assert.ok(!/document\.write\s*\(/.test(source), `document.write found in ${file}`);
    assert.ok(!/https?:\/\/[^\s'"]+\.js/.test(source), `remote script in ${file}`);
  }
  const htmlFiles = walk(extensionDir).filter((file) => file.endsWith('.html'));
  for (const file of htmlFiles) {
    const source = readFileSync(file, 'utf8');
    assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(source), `inline handler in ${file}`);
  }
});

test('no hardcoded API keys or secrets in the source tree', () => {
  const files = walk(extensionDir).filter((file) => /\.(js|html|css|json)$/.test(file));
  const patterns = [/AIza[0-9A-Za-z_\-]{30,}/, /sk-[A-Za-z0-9]{20,}/, /-----BEGIN [A-Z ]+PRIVATE KEY-----/];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const pattern of patterns) {
      assert.ok(!pattern.test(source), `secret-like value in ${file}`);
    }
  }
});

test('no external CDN or font links in the UI', () => {
  // The creator website is the only external address allowed in the pages.
  const ALLOWED_HOST = 'shayanmonavari.ir';
  const htmlFiles = walk(extensionDir).filter((file) => file.endsWith('.html'));
  for (const file of htmlFiles) {
    const source = readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    for (const [url] of source.matchAll(/https?:\/\/[^\s"'<>)]+/g)) {
      assert.equal(new URL(url).hostname.replace(/^www\./, ''), ALLOWED_HOST, `external URL ${url} in ${file}`);
    }
  }
});

test('the creator website is linked from the extension pages', () => {
  assert.equal(manifest.homepage_url, 'https://shayanmonavari.ir/');
  assert.equal(manifest.author, 'Shayan Monavari');
  for (const path of ['popup/popup.html', 'options/options.html']) {
    const source = readFileSync(join(extensionDir, path), 'utf8');
    const link = source.match(/<a[^>]*href="https:\/\/shayanmonavari\.ir\/"[^>]*>/);
    assert.ok(link, `no creator link in ${path}`);
    assert.match(link[0], /target="_blank"/, `creator link in ${path} must open a new tab`);
    assert.match(link[0], /rel="noopener"/, `creator link in ${path} needs rel=noopener`);
  }
});

test('required modules are present', () => {
  const required = [
    'core/constants.js',
    'core/settings.js',
    'core/storage.js',
    'core/secure-store.js',
    'core/i18n.js',
    'api-manager/key-manager.js',
    'api-manager/rate-limiter.js',
    'api-manager/errors.js',
    'ai/live-socket.js',
    'ai/gemini-client.js',
    'ai/dub-controller.js',
    'audio/audio-engine.js',
    'audio/pcm-capture-worklet.js',
    'audio/pcm-playback-worklet.js',
    'providers/registry.js',
    'providers/base.js',
    'offscreen/offscreen.js',
    'content/content-script.js',
    'popup/popup.js',
    'options/options.js',
  ];
  for (const path of required) {
    assert.ok(existsSync(join(extensionDir, path)), `missing ${path}`);
  }
});
