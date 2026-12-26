/**
 * Bounded error log. Nothing here contains audio or API keys; the message is
 * passed through redact() first.
 */
import { LIMITS } from './constants.js';
import { ERRORS_KEY, getLocal, setLocal } from './storage.js';

const SECRET_PATTERNS = [
  /key=([A-Za-z0-9_\-]{8,})/g,
  /AIza[0-9A-Za-z_\-]{10,}/g,
  /sk-[0-9A-Za-z_\-]{10,}/g,
  /Bearer\s+[0-9A-Za-z._\-]{10,}/g,
];

export function redact(text) {
  let out = String(text == null ? '' : text);
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, group) =>
      group ? match.replace(group, '[redacted]') : '[redacted]',
    );
  }
  return out.slice(0, 600);
}

export async function logError(scope, message, detail = '') {
  try {
    const list = (await getLocal(ERRORS_KEY, [])) || [];
    list.unshift({
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      at: Date.now(),
      scope: String(scope).slice(0, 40),
      message: redact(message),
      detail: redact(detail),
    });
    await setLocal(ERRORS_KEY, list.slice(0, LIMITS.MAX_ERROR_LOG));
  } catch {
    // Logging must never break a session.
  }
}

export async function listErrors() {
  return (await getLocal(ERRORS_KEY, [])) || [];
}

export async function clearErrors() {
  await setLocal(ERRORS_KEY, []);
}

export function makeLogger(getLevel) {
  return {
    error(scope, message, detail) {
      console.error(`[${scope}]`, message, detail || '');
      return logError(scope, message, detail);
    },
    info(...args) {
      if (getLevel() !== 'error') console.info(...args);
    },
    debug(...args) {
      if (getLevel() === 'debug') console.debug(...args);
    },
  };
}
