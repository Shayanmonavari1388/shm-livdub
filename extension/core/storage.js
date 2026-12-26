/**
 * Thin wrapper over chrome.storage so the rest of the code has one entry point.
 */
import { SETTINGS_KEY, DEFAULT_SETTINGS, normalizeSettings } from './settings.js';

export const RUNTIME_KEY = 'shm.runtime';
export const KEYS_KEY = 'shm.apikeys';
export const ERRORS_KEY = 'shm.errors';

function area(name) {
  return chrome.storage[name];
}

export async function getLocal(key, fallback = null) {
  try {
    const out = await area('local').get(key);
    return out && Object.prototype.hasOwnProperty.call(out, key) ? out[key] : fallback;
  } catch {
    return fallback;
  }
}

export async function setLocal(key, value) {
  await area('local').set({ [key]: value });
}

export async function removeLocal(key) {
  await area('local').remove(key);
}

export async function getSession(key, fallback = null) {
  try {
    const store = area('session') || area('local');
    const out = await store.get(key);
    return out && Object.prototype.hasOwnProperty.call(out, key) ? out[key] : fallback;
  } catch {
    return fallback;
  }
}

export async function setSession(key, value) {
  const store = area('session') || area('local');
  await store.set({ [key]: value });
}

export async function loadSettings() {
  const raw = await getLocal(SETTINGS_KEY, null);
  return normalizeSettings(raw || DEFAULT_SETTINGS);
}

export async function saveSettings(settings) {
  const clean = normalizeSettings(settings);
  await setLocal(SETTINGS_KEY, clean);
  return clean;
}

export async function loadRuntime() {
  return (
    (await getSession(RUNTIME_KEY, null)) || {
      state: 'idle',
      tabId: null,
      startedAt: null,
      providerId: null,
      keyId: null,
      message: '',
      error: null,
      stats: { sentKb: 0, recvKb: 0, lines: 0, reconnects: 0 },
    }
  );
}

export async function saveRuntime(runtime) {
  await setSession(RUNTIME_KEY, runtime);
  return runtime;
}
