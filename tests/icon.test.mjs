import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (rel) => createHash('sha256').update(readFileSync(join(root, rel))).digest('hex');

// Every LiveDub icon surface must carry the same new icon: app panel,
// installer, extension, Android, Linux, macOS and the website.
const ICON_FILES = [
  'assets/icon.png',
  'docs/assets/icon.png',
  'extension/icons/icon16.png',
  'extension/icons/icon24.png',
  'extension/icons/icon32.png',
  'extension/icons/icon48.png',
  'extension/icons/icon64.png',
  'extension/icons/icon128.png',
  'extension/icons/icon256.png',
  'installer/icons/shm-livdub.png',
  'installer/icons/shm-livdub.ico',
  'installer/icons/shm-livdub.icns',
  'installer/icons/icon16.png',
  'installer/icons/icon128.png',
  'installer/icons/icon256.png',
  'installer/icons/icon512.png',
  'runtime/ui/favicon.png',
  ...['android', 'android-studio'].flatMap((tree) =>
    ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].flatMap((density) => [
      `${tree}/app/src/main/res/mipmap-${density}/ic_launcher_foreground.png`,
      `${tree}/app/src/main/res/mipmap-${density}/ic_launcher.png`,
    ])),
];

test('the new icon exists on every LiveDub surface', () => {
  for (const rel of ICON_FILES) {
    assert.ok(existsSync(join(root, rel)), `missing icon ${rel}`);
    assert.ok(readFileSync(join(root, rel)).length > 500, `icon too small ${rel}`);
  }
});

test('same-size icons are identical across surfaces', () => {
  assert.equal(sha('assets/icon.png'), sha('docs/assets/icon.png'));
  assert.equal(sha('extension/icons/icon128.png'), sha('installer/icons/shm-livdub.png'));
  assert.equal(sha('extension/icons/icon128.png'), sha('installer/icons/icon128.png'));
  assert.equal(sha('extension/icons/icon256.png'), sha('runtime/ui/favicon.png'));
  assert.equal(
    sha('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png'),
    sha('android-studio/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png'));
});

test('restore-icons embeds every icon file so old binaries are replaced', () => {
  const restore = readFileSync(join(root, 'tools', 'restore-icons.mjs'), 'utf8');
  for (const rel of ICON_FILES) {
    assert.ok(restore.includes(`"${rel}"`), `restore-icons missing ${rel}`);
  }
});

test('the website and desktop packages use the new icon', () => {
  const site = readFileSync(join(root, 'docs', 'index.html'), 'utf8');
  assert.match(site, /assets\/icon\.png/);
  const desktop = readFileSync(join(root, 'tools', 'build-desktop.mjs'), 'utf8');
  assert.match(desktop, /shm-livdub\.icns/);
  assert.match(desktop, /ShM-LiveDub\.app/);
  assert.match(desktop, /CFBundleIconFile/);
});
