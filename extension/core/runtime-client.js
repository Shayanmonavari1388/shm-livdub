/**
 * Client for the local runtime HTTP API.
 *
 * The token comes from the pairing step and is stored in settings. Every call
 * has a timeout, so a dead runtime never freezes the extension.
 */
const DEFAULT_TIMEOUT_MS = 15000;

export function runtimeBase(settings) {
  const url = (settings && settings.engine && settings.engine.runtimeUrl) || 'http://127.0.0.1:8747';
  return String(url).replace(/\/+$/, '');
}

export function runtimeToken(settings) {
  return (settings && settings.engine && settings.engine.runtimeToken) || '';
}

/** Only loopback addresses are allowed, so the token never leaves this machine. */
export function isLoopbackUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (host === '127.0.0.1' || host === '::1' || host === 'localhost')
    );
  } catch {
    return false;
  }
}

export class RuntimeOfflineError extends Error {
  constructor(message) {
    super(message);
    this.code = 'runtime-offline';
  }
}

/**
 * One request to the runtime.
 * @returns {Promise<object>} parsed JSON, with `ok` from the server
 */
export async function runtimeRequest(settings, path, { method = 'GET', body = null, timeoutMs = DEFAULT_TIMEOUT_MS, raw = false } = {}) {
  const base = runtimeBase(settings);
  if (!isLoopbackUrl(base)) throw new RuntimeOfflineError('runtime-url-not-loopback');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${base}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        'x-livdub-token': runtimeToken(settings),
        ...(body && !raw ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: raw ? body : JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { ok: false, error: `bad-response: ${text.slice(0, 120)}` };
    }
    if (!response.ok && data && data.ok === undefined) data.ok = false;
    return data || { ok: false, error: 'empty-response' };
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new RuntimeOfflineError('runtime-timeout');
    }
    throw new RuntimeOfflineError(`runtime-offline: ${error.message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Pair with a code printed by the runtime, and return the token. */
export async function pairRuntime(settings, code) {
  const base = runtimeBase(settings);
  if (!isLoopbackUrl(base)) throw new RuntimeOfflineError('runtime-url-not-loopback');
  const response = await fetch(`${base}/v1/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: String(code || '').trim() }),
  });
  const data = await response.json().catch(() => ({ ok: false, error: 'bad-response' }));
  return data;
}

/**
 * Ask the runtime for the token without a code. The runtime answers only a
 * Chrome extension page or a page on this machine, so this is safe on loopback.
 */
export async function pairRuntimeAuto(settings) {
  const base = runtimeBase(settings);
  if (!isLoopbackUrl(base)) throw new RuntimeOfflineError('runtime-url-not-loopback');
  try {
    const response = await fetch(`${base}/v1/pair/auto`, { method: 'POST' });
    return await response.json().catch(() => ({ ok: false, error: 'bad-response' }));
  } catch (error) {
    return { ok: false, error: `runtime-offline: ${error.message}` };
  }
}

export async function runtimeHealth(settings, timeoutMs = 3000) {
  try {
    const base = runtimeBase(settings);
    if (!isLoopbackUrl(base)) return { ok: false, error: 'runtime-url-not-loopback' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetch(`${base}/v1/health`, { signal: controller.signal });
    clearTimeout(timer);
    const data = await response.json();
    return { ok: response.ok && data.ok !== false, ...data };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

/** Base64 PCM16 loaded from a runtime answer. */
export function base64ToPcm(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const pcm = new Int16Array(bytes.length / 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < pcm.length; i += 1) pcm[i] = view.getInt16(i * 2, true);
  return pcm;
}

export function pcmToBase64(int16) {
  const bytes = new Uint8Array(int16.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < int16.length; i += 1) view.setInt16(i * 2, int16[i], true);
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
