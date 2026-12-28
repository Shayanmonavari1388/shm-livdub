// Build a self-contained desktop package for the current OS.
// Copies the local engine, the Chrome extension and the running Node.js
// binary into dist/desktop/<name>/ so the user needs nothing pre-installed.
// Usage: node tools/build-desktop.mjs <windows|macos|linux>
import { cp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { restoreIcons } from './restore-icons.mjs';

restoreIcons();
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const platform = process.argv[2];
if (!['windows', 'macos', 'linux'].includes(platform)) {
  console.error('usage: node tools/build-desktop.mjs <windows|macos|linux>');
  process.exit(1);
}
const arch = process.arch; // x64 | arm64
const version = '1.1.11';
const name = `shm-livdub-${version}-${platform}-${arch}`;
const out = join(root, 'dist', 'desktop', name);

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'node'), { recursive: true });

// Local engine (with its dependencies when installed) + extension + guides.
await cp(join(root, 'runtime'), join(out, 'runtime'), { recursive: true });
await cp(join(root, 'extension'), join(out, 'extension'), { recursive: true });
await mkdir(join(out, 'docs'), { recursive: true });
for (const doc of ['tutorial-fa.md', 'install-fa.md', 'desktop-apps-fa.md', 'local-engine-fa.md']) {
  const src = join(root, 'docs', doc);
  if (existsSync(src)) await cp(src, join(out, 'docs', doc));
}
await cp(join(root, 'LICENSE'), join(out, 'LICENSE'));

// The new Sh.M LiveDub icon ships in every desktop package.
await mkdir(join(out, 'icons'), { recursive: true });
for (const icon of ['shm-livdub.png', 'shm-livdub.ico', 'shm-livdub.icns',
  'icon16.png', 'icon24.png', 'icon32.png', 'icon48.png', 'icon64.png',
  'icon128.png', 'icon256.png', 'icon512.png']) {
  await cp(join(root, 'installer', 'icons', icon), join(out, 'icons', icon));
}

// Bundled Node.js runtime for this OS/architecture.
const nodeName = platform === 'windows' ? 'node.exe' : 'node';
await cp(process.execPath, join(out, 'node', nodeName));
if (platform !== 'windows') await chmod(join(out, 'node', nodeName), 0o755);

// Launchers.
if (platform === 'windows') {
  await writeFile(join(out, 'Start-LiveDub.cmd'),
    '@echo off\r\nchcp 65001 >nul\r\ntitle Sh.M LiveDub - Local Engine\r\ncd /d "%~dp0"\r\n' +
    '"%~dp0node\\node.exe" runtime\\bin\\livdub-runtime.js serve --open\r\npause\r\n');
} else {
  const launcher = platform === 'macos' ? 'Start-LiveDub.command' : 'start-livdub.sh';
  await writeFile(join(out, launcher),
    '#!/bin/sh\ncd "$(dirname "$0")" || exit 1\n' +
    'exec ./node/node runtime/bin/livdub-runtime.js serve --open\n');
  await chmod(join(out, launcher), 0o755);
}

if (platform === 'macos') {
  // A real .app bundle so Finder, Dock and Launchpad show the new icon.
  const app = join(out, 'ShM-LiveDub.app', 'Contents');
  await mkdir(join(app, 'MacOS'), { recursive: true });
  await mkdir(join(app, 'Resources'), { recursive: true });
  await cp(join(root, 'installer', 'icons', 'shm-livdub.icns'),
    join(app, 'Resources', 'shm-livdub.icns'));
  await writeFile(join(app, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Sh.M LiveDub</string>
  <key>CFBundleDisplayName</key><string>Sh.M LiveDub</string>
  <key>CFBundleIdentifier</key><string>ir.shayanmonavari.livdub</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleExecutable</key><string>ShM-LiveDub</string>
  <key>CFBundleIconFile</key><string>shm-livdub</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
</dict>
</plist>
`);
  await writeFile(join(app, 'MacOS', 'ShM-LiveDub'),
    '#!/bin/sh\ncd "$(dirname "$0")/../../.." || exit 1\n' +
    'exec ./node/node runtime/bin/livdub-runtime.js serve --open\n');
  await chmod(join(app, 'MacOS', 'ShM-LiveDub'), 0o755);
}

if (platform === 'linux') {
  await writeFile(join(out, 'shm-livdub.desktop'),
    '[Desktop Entry]\nType=Application\nName=Sh.M LiveDub\n' +
    'Comment=Live AI dubbing local engine\nExec=./start-livdub.sh\n' +
    'Icon=icons/icon256.png\nTerminal=false\nCategories=AudioVideo;Audio;\n');
}

await writeFile(join(out, 'README-INSTALL.txt'), `Sh.M LiveDub AI ${version} - ${platform} (${arch})
Creator: Shayan Monavari - https://shayanmonavari.ir/

ENGLISH
1. Start the local engine: ${platform === 'windows' ? 'double-click Start-LiveDub.cmd' : platform === 'macos' ? 'double-click Start-LiveDub.command (first time: right-click > Open)' : 'run ./start-livdub.sh'}.
   The control panel opens at http://127.0.0.1:8747/ui
2. Chrome extension: open chrome://extensions, enable Developer mode,
   choose "Load unpacked" and select the extension folder in this package.
3. In the extension panel add your own API key, or choose the local engine.
Node.js is bundled in the node folder; nothing else must be installed.

فارسی
۱. موتور محلی را اجرا کنید: ${platform === 'windows' ? 'روی Start-LiveDub.cmd دوبار کلیک کنید' : platform === 'macos' ? 'روی Start-LiveDub.command دوبار کلیک کنید (بار اول: راست‌کلیک و Open)' : 'دستور ./start-livdub.sh را اجرا کنید'}.
   پنل کنترل در http://127.0.0.1:8747/ui باز می‌شود.
۲. افزونه کروم: در chrome://extensions حالت Developer mode را روشن کنید،
   Load unpacked را بزنید و پوشه extension همین بسته را انتخاب کنید.
۳. در پنل افزونه کلید API خودتان را وارد کنید یا موتور محلی را انتخاب کنید.
Node.js داخل پوشه node همراه بسته است و نصب دیگری لازم نیست.
`);

console.log(out);
