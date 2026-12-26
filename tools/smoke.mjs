/**
 * Smoke test: load the unpacked extension in Chromium and open both UI pages.
 * It fails if the manifest is rejected, if a page throws, or if a section is empty.
 */
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const extensionPath = join(root, 'extension');
const shotsDir = join(root, 'dist', 'screenshots');
mkdirSync(shotsDir, { recursive: true });

const failures = [];
const errors = [];

const context = await chromium.launchPersistentContext(join(root, 'dist', '.profile'), {
  channel: 'chromium',
  headless: true,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    '--no-sandbox',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

let worker = context.serviceWorkers()[0];
if (!worker) {
  try {
    worker = await context.waitForEvent('serviceworker', { timeout: 15000 });
  } catch {
    failures.push('service worker did not start (manifest rejected?)');
  }
}

let extensionId = null;
if (worker) {
  extensionId = new URL(worker.url()).host;
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  console.log(`service worker up: ${extensionId}`);
  console.log(`manifest: ${manifest.name} v${manifest.version} (MV${manifest.manifest_version})`);
  const permissions = await worker.evaluate(() => chrome.permissions.getAll());
  console.log(`granted permissions: ${permissions.permissions.join(', ')}`);

  // Real storage round trip through the module graph used by the worker.
  const storageCheck = await worker.evaluate(async () => {
    await chrome.storage.local.set({ 'smoke.check': 42 });
    const out = await chrome.storage.local.get('smoke.check');
    await chrome.storage.local.remove('smoke.check');
    return out['smoke.check'];
  });
  if (storageCheck !== 42) failures.push('chrome.storage.local round trip failed');
  else console.log('storage round trip ok');
}

if (!extensionId) {
  console.error(failures.join('\n'));
  await context.close();
  process.exit(1);
}

function attach(page, label) {
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label}: ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
}

// --- Options page ---
const optionsPage = await context.newPage();
attach(optionsPage, 'options');
await optionsPage.goto(`chrome-extension://${extensionId}/options/options.html`);
await optionsPage.waitForSelector('#sec-keys', { timeout: 10000 });

const sections = ['keys', 'translation', 'audio', 'subtitles', 'advanced', 'history', 'logs', 'test', 'help'];
const sectionReport = [];
for (const section of sections) {
  await optionsPage.click(`#nav button[data-section="${section}"]`);
  await optionsPage.waitForTimeout(120);
  const visible = await optionsPage.isVisible(`#sec-${section}`);
  const textLength = await optionsPage.$eval(`#sec-${section}`, (el) => el.innerText.trim().length);
  sectionReport.push(`${section}:${visible ? 'visible' : 'HIDDEN'}/${textLength}`);
  if (!visible) failures.push(`options section ${section} not visible`);
  if (textLength < 5) failures.push(`options section ${section} is empty`);
}
console.log(`options sections -> ${sectionReport.join(' ')}`);

await optionsPage.click('#nav button[data-section="keys"]');
await optionsPage.screenshot({ path: join(shotsDir, 'options-keys.png'), fullPage: true });

// Add a key through the real form and check that it appears and is stored encrypted.
await optionsPage.fill('#keyName', 'Smoke key');
await optionsPage.fill('#keySecret', 'AIzaSySmokeTestKey_1234567890');
await optionsPage.fill('#keyModel', 'gemini-3.5-live-translate-preview');
await optionsPage.click('#keySaveBtn');
await optionsPage.waitForTimeout(700);
const keyCards = await optionsPage.$$eval('.key-card', (nodes) => nodes.length);
console.log(`keys after add: ${keyCards}`);
if (keyCards !== 1) failures.push('added key did not render');

const stored = await worker.evaluate(async () => {
  const record = await chrome.storage.local.get('shm.apikeys');
  const keys = (record['shm.apikeys'] || []).map((k) => ({ ...k, secret: undefined }));
  const all = await chrome.storage.local.get(null);
  const rawDump = JSON.stringify(all);
  return { keys, hasPlainSecret: rawDump.includes('AIzaSySmokeTestKey_1234567890') };
});
if (stored.hasPlainSecret) failures.push('API key stored in plain text');
else console.log('key stored without plain text');
if (!stored.keys.length || stored.keys[0].hint) console.log(`key record: ${JSON.stringify(stored.keys[0])}`);

await optionsPage.screenshot({ path: join(shotsDir, 'options-keys-with-key.png'), fullPage: true });

// SUBTITLES section screenshot for visual review.
await optionsPage.click('#nav button[data-section="subtitles"]');
await optionsPage.waitForTimeout(150);
await optionsPage.screenshot({ path: join(shotsDir, 'options-subtitles.png'), fullPage: true });

// --- Popup page ---
const popupPage = await context.newPage();
attach(popupPage, 'popup');
await popupPage.setViewportSize({ width: 372, height: 640 });
await popupPage.goto(`chrome-extension://${extensionId}/popup/popup.html`);
await popupPage.waitForSelector('#startBtn', { timeout: 10000 });
await popupPage.waitForTimeout(400);
const popupState = await popupPage.evaluate(() => ({
  status: document.getElementById('statusText')?.textContent,
  activeKey: document.getElementById('activeKey')?.textContent,
  targets: document.getElementById('targetLang')?.options.length,
  lang: document.documentElement.dir,
  startDisabled: document.getElementById('startBtn')?.disabled,
}));
console.log(`popup -> ${JSON.stringify(popupState)}`);
if (!popupState.targets || popupState.targets < 10) failures.push('popup language list is empty');
if (popupState.lang !== 'rtl') failures.push('popup is not RTL for Persian');
await popupPage.screenshot({ path: join(shotsDir, 'popup.png') });

// GET_STATE round trip through the popup's own message channel.
const popupResponse = await popupPage.evaluate(async () => {
  return await new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'state:get' }, (response) => resolve(response));
  });
});
if (!popupResponse || !popupResponse.ok) failures.push('GET_STATE failed from the popup');
else console.log(`state:get ok, state=${popupResponse.runtime.state}, keys=${popupResponse.keys.length}`);

// Clean the test key so the fresh profile stays tidy.
await worker.evaluate(async () => {
  await chrome.storage.local.remove(['shm.apikeys', 'shm.errors']);
  const all = await chrome.storage.local.get(null);
  const secretKeys = Object.keys(all).filter((key) => key.startsWith('shm.secret.'));
  if (secretKeys.length) await chrome.storage.local.remove(secretKeys);
});
await context.close();

const relevantErrors = errors.filter((line) => !/favicon|net::ERR_FILE_NOT_FOUND/.test(line));
if (relevantErrors.length) {
  console.error('\nConsole errors:');
  for (const line of relevantErrors) console.error(`  ${line}`);
  failures.push(`${relevantErrors.length} console error(s)`);
}

if (failures.length) {
  console.error('\nSmoke test failures:');
  for (const line of failures) console.error(`  ✕ ${line}`);
  process.exit(1);
}
console.log('\nSmoke test passed');
