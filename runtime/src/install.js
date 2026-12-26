/**
 * Installer for the Native Messaging host.
 *
 * It writes one launcher script and one host manifest, in the folders Chrome
 * reads on this operating system. Nothing runs with high rights and nothing is
 * downloaded. The user must pass the extension id shown on chrome://extensions.
 */
import { promises as fs } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runCommand } from './hardware.js';
import { homeDir } from './server.js';
import { HOST_NAME } from './native-host.js';

const here = dirname(fileURLToPath(import.meta.url));
const NATIVE_HOST = join(here, 'native-host.js');
const NODE = process.execPath;

export function chromeHostDirs({ platform = process.platform, home = homedir() } = {}) {
  if (platform === 'darwin') {
    return [
      join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts'),
      join(home, 'Library', 'Application Support', 'Chromium', 'NativeMessagingHosts'),
    ];
  }
  if (platform === 'win32') return [join(homeDir(), 'native-host')];
  return [
    join(home, '.config', 'google-chrome', 'NativeMessagingHosts'),
    join(home, '.config', 'chromium', 'NativeMessagingHosts'),
    join(home, '.config', 'google-chrome-beta', 'NativeMessagingHosts'),
  ];
}

export function hostManifest({ launcherPath, extensionId }) {
  return {
    name: HOST_NAME,
    description: 'Sh.M LiveDub Local Runtime bridge',
    path: launcherPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
}

async function writeLauncher({ platform = process.platform } = {}) {
  const dir = join(homeDir(), 'native-host');
  await fs.mkdir(dir, { recursive: true });
  if (platform === 'win32') {
    const path = join(dir, 'livdub-host.cmd');
    await fs.writeFile(path, `@echo off\r\n"${NODE}" "${NATIVE_HOST}" --chrome\r\n`, 'utf8');
    return path;
  }
  const path = join(dir, 'livdub-host.sh');
  await fs.writeFile(path, `#!/bin/sh\nexec "${NODE}" "${NATIVE_HOST}" --chrome\n`, 'utf8');
  await fs.chmod(path, 0o755);
  return path;
}

/** Install the host for one Chrome profile family. */
export async function installNativeHost({ extensionId, platform = process.platform } = {}) {
  if (!/^[a-p]{32}$/.test(String(extensionId || ''))) {
    throw new Error('bad-extension-id: pass the 32 letter id from chrome://extensions');
  }
  const launcher = await writeLauncher({ platform });
  const manifest = hostManifest({ launcherPath: launcher, extensionId });
  const written = [];

  if (platform === 'win32') {
    const manifestPath = join(homeDir(), 'native-host', `${HOST_NAME}.json`);
    await fs.mkdir(dirname(manifestPath), { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    const key = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;
    await runCommand('reg', ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPath, '/f']);
    written.push(manifestPath);
    return { ok: true, manifestPath, launcher, written, registry: key };
  }

  for (const dir of chromeHostDirs({ platform })) {
    await fs.mkdir(dir, { recursive: true });
    const path = join(dir, `${HOST_NAME}.json`);
    await fs.writeFile(path, JSON.stringify(manifest, null, 2), 'utf8');
    written.push(path);
  }
  return { ok: true, launcher, written, manifestPath: written[0] };
}

/** Remove the host manifest files and the launcher. */
export async function uninstallNativeHost({ platform = process.platform } = {}) {
  const removed = [];
  const targets =
    platform === 'win32'
      ? [join(homeDir(), 'native-host', `${HOST_NAME}.json`)]
      : chromeHostDirs({ platform }).map((dir) => join(dir, `${HOST_NAME}.json`));
  for (const path of targets) {
    try {
      await fs.rm(path, { force: true });
      removed.push(path);
    } catch {
      // ignore
    }
  }
  if (platform === 'win32') {
    await runCommand('reg', [
      'delete',
      `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
      '/f',
    ]);
  }
  await fs.rm(join(homeDir(), 'native-host'), { recursive: true, force: true }).catch(() => {});
  return { ok: true, removed };
}
