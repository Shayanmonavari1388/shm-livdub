/**
 * Desktop helpers for the Windows starter: open the control panel in an
 * app-style window, and open the models folder.
 *
 * Nothing here is required for dubbing. If a window cannot open, the server
 * keeps running and the user can type the address by hand.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

function launch(command, args) {
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    // A missing program must not crash the runtime; the address still works.
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function browserCandidates() {
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  return [
    process.env.LIVDUB_BROWSER || '',
    join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
}

/**
 * Open the control panel. On Windows this uses the Edge or Chrome app window
 * (no tabs, no address bar), so it looks like a normal program.
 */
export function openWindow(url) {
  if (process.env.LIVDUB_NO_OPEN === '1') return { ok: true, skipped: true };
  const profile = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'ShM LiveDub', 'panel-profile')
    : '';
  const args = [`--app=${url}`, '--window-size=1180,860', ...(profile ? [`--user-data-dir=${profile}`] : [])];

  if (process.platform === 'win32') {
    for (const candidate of browserCandidates()) {
      if (existsSync(candidate)) {
        return { ok: launch(candidate, args), via: candidate };
      }
    }
    return { ok: launch('cmd', ['/c', 'start', '', url]), via: 'default-browser' };
  }

  if (process.platform === 'darwin') {
    return { ok: launch('open', [url]), via: 'open' };
  }

  // Linux: an app window when Chromium is installed, else the default browser.
  for (const candidate of ['chromium', 'google-chrome', 'chromium-browser']) {
    if (launch(candidate, args)) return { ok: true, via: candidate };
  }
  return { ok: launch('xdg-open', [url]), via: 'xdg-open' };
}

/** Open a folder in the system file manager. */
export function openFolder(target) {
  if (process.env.LIVDUB_NO_OPEN === '1') return { ok: true, skipped: true };
  if (process.platform === 'win32') return { ok: launch('explorer', [target]), via: 'explorer' };
  if (process.platform === 'darwin') return { ok: launch('open', [target]), via: 'open' };
  return { ok: launch('xdg-open', [target]), via: 'xdg-open' };
}
