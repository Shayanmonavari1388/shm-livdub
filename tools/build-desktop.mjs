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
const version = '1.1.14';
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

// Launchers: a real desktop app on every system, no script files to
// double-click. Windows gets ShM-LiveDub.exe (compiled in CI from
// installer/windows/launcher.cs), macOS a self-contained .app bundle,
// Linux an installable app with menu entry, icon and desktop shortcut.
if (platform === 'macos') {
  const app = join(out, 'ShM-LiveDub.app', 'Contents');
  const resources = join(app, 'Resources');
  await mkdir(join(app, 'MacOS'), { recursive: true });
  await mkdir(resources, { recursive: true });
  // Everything the app needs lives inside the bundle, so the user can
  // drag ShM-LiveDub.app to Applications or the Desktop and it works.
  await cp(join(out, 'runtime'), join(resources, 'runtime'), { recursive: true });
  await cp(join(out, 'node'), join(resources, 'node'), { recursive: true });
  await cp(join(out, 'icons'), join(resources, 'icons'), { recursive: true });
  await cp(join(root, 'installer', 'icons', 'shm-livdub.icns'),
    join(resources, 'shm-livdub.icns'));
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
    '#!/bin/sh\ncd "$(dirname "$0")/../Resources" || exit 1\n' +
    'exec ./node/node runtime/bin/livdub-runtime.js serve --open\n');
  await chmod(join(app, 'MacOS', 'ShM-LiveDub'), 0o755);
  // The loose copies are inside the app now; keep only the extension
  // folder at the top level for Chrome "Load unpacked".
  await rm(join(out, 'runtime'), { recursive: true, force: true });
  await rm(join(out, 'node'), { recursive: true, force: true });
  await rm(join(out, 'icons'), { recursive: true, force: true });
}

if (platform === 'linux') {
  // install.sh copies the app, adds the menu entry with its icon and
  // creates a desktop shortcut.
  for (const file of ['install.sh', 'uninstall.sh', 'livdub-runtime']) {
    await cp(join(root, 'installer', 'linux', file), join(out, file));
    await chmod(join(out, file), 0o755);
  }
  await mkdir(join(out, 'node', 'bin'), { recursive: true });
  await cp(join(out, 'node', 'node'), join(out, 'node', 'bin', 'node'));
  await chmod(join(out, 'node', 'bin', 'node'), 0o755);
  await rm(join(out, 'node', 'node'), { force: true });
}

await writeFile(join(out, 'README-INSTALL.txt'), `Sh.M LiveDub AI ${version} - ${platform} (${arch})
Creator: Shayan Monavari - https://shayanmonavari.ir/

ENGLISH
1. Start the app: ${platform === 'windows' ? 'double-click ShM-LiveDub.exe (or use the Setup, which creates a desktop shortcut with the app icon)' : platform === 'macos' ? 'drag ShM-LiveDub.app to Applications or your Desktop, then double-click it (first time: right-click > Open)' : 'run ./install.sh once; it adds Sh.M LiveDub to your menu and Desktop with its icon, then click the desktop shortcut'}.
   The control panel opens at http://127.0.0.1:8747/ui
2. Chrome extension: open chrome://extensions, enable Developer mode,
   choose "Load unpacked" and select the extension folder in this package.
3. In the extension panel add your own API key, or choose the local engine.
Node.js and ffmpeg are bundled; nothing else must be installed.

فارسی
۱. برنامه را اجرا کنید: ${platform === 'windows' ? 'روی ShM-LiveDub.exe دوبار کلیک کنید (یا Setup را نصب کنید تا میان‌بر دسکتاپ با آیکون برنامه ساخته شود)' : platform === 'macos' ? 'برنامه ShM-LiveDub.app را به Applications یا دسکتاپ بکشید و دوبار کلیک کنید (بار اول: راست‌کلیک و Open)' : 'یک بار ./install.sh را اجرا کنید؛ Sh.M LiveDub با آیکون خودش به منو و دسکتاپ اضافه می‌شود، بعد روی میان‌بر دسکتاپ کلیک کنید'}.
   پنل کنترل در http://127.0.0.1:8747/ui باز می‌شود.
۲. افزونه کروم: در chrome://extensions حالت Developer mode را روشن کنید،
   Load unpacked را بزنید و پوشه extension همین بسته را انتخاب کنید.
۳. در پنل افزونه کلید API خودتان را وارد کنید یا موتور محلی را انتخاب کنید.
Node.js و ffmpeg همراه برنامه‌اند و نصب دیگری لازم نیست.
`);

console.log(out);
