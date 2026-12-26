/**
 * Multi API key manager.
 *
 * Storage layout in chrome.storage.local:
 *   shm.apikeys            -> array of public records (no secret material)
 *   shm.secret.<keyId>     -> AES-GCM blob from secure-store.js
 *
 * Records never contain the raw key. Selection rules (also covered by tests):
 *   1. a usable enabled key of the requested provider
 *   2. manual selection wins when that key is usable
 *   3. auth failures disable a key until it is edited or retested
 *   4. quota/rate failures set a cooldown and rotate to another key
 *   5. transient failures retry the same key, with a bounded attempt count
 */
import { FAILURE, HEALTH, LIMITS } from '../core/constants.js';
import { KEYS_KEY, getLocal, setLocal, removeLocal } from '../core/storage.js';
import { encryptSecret, decryptSecret } from '../core/secure-store.js';
import { uid } from '../utils/format.js';
import { classifyFailure } from './errors.js';

export function secretStorageKey(keyId) {
  return `shm.secret.${keyId}`;
}

export function normalizeRecord(raw) {
  const now = Date.now();
  const record = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid('key'),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : 'Key',
    providerId: typeof raw.providerId === 'string' ? raw.providerId : 'gemini-live-translate',
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim().slice(0, 120) : '',
    enabled: raw.enabled !== false,
    hint: typeof raw.hint === 'string' ? raw.hint : '',
    createdAt: Number(raw.createdAt) || now,
    updatedAt: Number(raw.updatedAt) || now,
    lastUsedAt: Number(raw.lastUsedAt) || 0,
    failures: Number(raw.failures) || 0,
    successes: Number(raw.successes) || 0,
    cooldownUntil: Number(raw.cooldownUntil) || 0,
    health: {
      state: Object.values(HEALTH).includes(raw.health && raw.health.state)
        ? raw.health.state
        : HEALTH.UNKNOWN,
      message: raw.health && typeof raw.health.message === 'string' ? raw.health.message.slice(0, 200) : '',
      checkedAt: Number(raw.health && raw.health.checkedAt) || 0,
    },
    usage: {
      requests: Number(raw.usage && raw.usage.requests) || 0,
      minutes: Number(raw.usage && raw.usage.minutes) || 0,
      updatedAt: Number(raw.usage && raw.usage.updatedAt) || 0,
    },
  };
  return record;
}

export function isKeyUsable(record, now = Date.now()) {
  if (!record || !record.enabled) return false;
  if (record.health.state === HEALTH.AUTH) return false;
  if (record.cooldownUntil && record.cooldownUntil > now) return false;
  return true;
}

const HEALTH_RANK = {
  [HEALTH.OK]: 0,
  [HEALTH.UNKNOWN]: 1,
  [HEALTH.RATE]: 2,
  [HEALTH.ERROR]: 3,
  [HEALTH.QUOTA]: 4,
  [HEALTH.AUTH]: 5,
};

export function scoreKey(record, now = Date.now()) {
  const rank = HEALTH_RANK[record.health.state] ?? 1;
  const cooldownPenalty = record.cooldownUntil > now ? 100 : 0;
  return rank * 1000 + cooldownPenalty + Math.min(999, record.failures) + 0;
}

/**
 * @param {Array} records
 * @param {{providerId?:string, manualKeyId?:string|null, excludeIds?:string[], now?:number}} options
 * @returns {{record: object|null, reason: string}}
 */
export function selectKey(records, options = {}) {
  const now = options.now || Date.now();
  const exclude = new Set(options.excludeIds || []);
  const list = (records || []).map(normalizeRecord);

  if (options.manualKeyId) {
    const manual = list.find((r) => r.id === options.manualKeyId);
    if (manual && !exclude.has(manual.id) && isKeyUsable(manual, now)) {
      return { record: manual, reason: 'manual' };
    }
    if (manual && manual.enabled && manual.health.state === HEALTH.AUTH) {
      return { record: null, reason: 'manual-key-invalid' };
    }
    if (manual && manual.cooldownUntil > now && !exclude.has(manual.id)) {
      return { record: null, reason: 'manual-key-cooling' };
    }
  }

  const candidates = list.filter(
    (r) =>
      r.enabled &&
      !exclude.has(r.id) &&
      isKeyUsable(r, now) &&
      (!options.providerId || r.providerId === options.providerId),
  );
  if (!candidates.length) {
    const enabled = list.filter((r) => r.enabled && !exclude.has(r.id));
    if (!enabled.length) return { record: null, reason: 'no-keys' };
    const wrongProvider = enabled.every((r) => options.providerId && r.providerId !== options.providerId);
    if (wrongProvider) return { record: null, reason: 'no-key-for-provider' };
    if (enabled.every((r) => r.health.state === HEALTH.AUTH)) return { record: null, reason: 'all-keys-invalid' };
    return { record: null, reason: 'all-keys-cooling' };
  }

  candidates.sort((a, b) => {
    const byScore = scoreKey(a, now) - scoreKey(b, now);
    if (byScore !== 0) return byScore;
    if (a.lastUsedAt !== b.lastUsedAt) return a.lastUsedAt - b.lastUsedAt; // spread load
    return a.id.localeCompare(b.id);
  });
  return { record: candidates[0], reason: 'auto' };
}

/**
 * @param {object} record
 * @param {{ok:boolean, failure?:string, message?:string, now?:number, cooldownMs?:number, usage?:object}} outcome
 */
export function applyOutcome(record, outcome) {
  const now = outcome.now || Date.now();
  const cooldownMs = Number.isFinite(outcome.cooldownMs) ? outcome.cooldownMs : 60000;
  const next = normalizeRecord(record);

  if (outcome.ok) {
    next.successes += 1;
    next.failures = 0;
    next.lastUsedAt = now;
    next.cooldownUntil = 0;
    next.health = { state: HEALTH.OK, message: '', checkedAt: now };
    next.usage = {
      requests: next.usage.requests + 1,
      minutes:
        next.usage.minutes +
        (outcome.usage && Number(outcome.usage.minutes) > 0 ? Number(outcome.usage.minutes) : 0),
      updatedAt: now,
    };
    return next;
  }

  const kind = outcome.failure || FAILURE.UNKNOWN;
  next.failures += 1;
  next.lastUsedAt = now;
  next.health = {
    state:
      kind === FAILURE.AUTH
        ? HEALTH.AUTH
        : kind === FAILURE.QUOTA
          ? HEALTH.QUOTA
          : kind === FAILURE.RATE
            ? HEALTH.RATE
            : HEALTH.ERROR,
    message: String(outcome.message || '').slice(0, 200),
    checkedAt: now,
  };
  if (kind === FAILURE.QUOTA) next.cooldownUntil = now + Math.max(cooldownMs, 60000);
  else if (kind === FAILURE.RATE) next.cooldownUntil = now + Math.min(cooldownMs, 20000);
  else if (kind === FAILURE.TRANSIENT) next.cooldownUntil = now + Math.min(cooldownMs, 5000);
  return next;
}

export function classifyThrown(error) {
  if (!error) return { failure: FAILURE.UNKNOWN, message: 'unknown' };
  if (error.name === 'AbortError') return { failure: FAILURE.TRANSIENT, message: 'aborted' };
  const message = error.message || String(error);
  return { failure: classifyFailure({ message, reason: error.code }), message };
}

export function publicView(record) {
  const r = normalizeRecord(record);
  return {
    id: r.id,
    name: r.name,
    providerId: r.providerId,
    model: r.model,
    enabled: r.enabled,
    hint: r.hint,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    lastUsedAt: r.lastUsedAt,
    failures: r.failures,
    successes: r.successes,
    cooldownUntil: r.cooldownUntil,
    health: r.health,
    usage: r.usage,
  };
}

/* ------------------------------------------------------------------ */
/* Storage-facing API (used by the service worker only)                */
/* ------------------------------------------------------------------ */

export async function listKeys() {
  const raw = (await getLocal(KEYS_KEY, [])) || [];
  return Array.isArray(raw) ? raw.map(normalizeRecord) : [];
}

export async function saveKeys(records) {
  const clean = (records || []).slice(0, LIMITS.MAX_KEYS).map(normalizeRecord);
  await setLocal(KEYS_KEY, clean);
  return clean;
}

export function validateSecret(secret) {
  if (typeof secret !== 'string') return 'secret-required';
  const value = secret.trim();
  if (value.length < 8 || value.length > LIMITS.MAX_SECRET_LENGTH) return 'secret-length';
  if (/\s/.test(value)) return 'secret-whitespace';
  return null;
}

export async function addKey({ name, providerId, model, secret }) {
  const invalid = validateSecret(secret);
  if (invalid) throw new Error(invalid);
  const records = await listKeys();
  if (records.length >= LIMITS.MAX_KEYS) throw new Error('too-many-keys');
  const record = normalizeRecord({
    name: name || `Key ${records.length + 1}`,
    providerId,
    model,
    hint: `${String(secret).trim().slice(0, 4)}…${String(secret).trim().slice(-4)}`,
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
  const blob = await encryptSecret(String(secret).trim());
  await setLocal(secretStorageKey(record.id), blob);
  await saveKeys([...records, record]);
  return publicView(record);
}

export async function updateKey(id, patch = {}) {
  const records = await listKeys();
  const index = records.findIndex((r) => r.id === id);
  if (index < 0) throw new Error('key-not-found');
  const current = records[index];
  const next = normalizeRecord({
    ...current,
    name: patch.name !== undefined ? patch.name : current.name,
    providerId: patch.providerId !== undefined ? patch.providerId : current.providerId,
    model: patch.model !== undefined ? patch.model : current.model,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    updatedAt: Date.now(),
    health:
      patch.enabled === true || patch.secret || patch.model
        ? { state: HEALTH.UNKNOWN, message: '', checkedAt: 0 }
        : current.health,
    cooldownUntil: patch.enabled === true ? 0 : current.cooldownUntil,
  });
  if (patch.secret) {
    const invalid = validateSecret(patch.secret);
    if (invalid) throw new Error(invalid);
    const blob = await encryptSecret(String(patch.secret).trim());
    await setLocal(secretStorageKey(id), blob);
    next.hint = `${String(patch.secret).trim().slice(0, 4)}…${String(patch.secret).trim().slice(-4)}`;
  }
  records[index] = next;
  await saveKeys(records);
  return publicView(next);
}

export async function deleteKey(id) {
  const records = await listKeys();
  await saveKeys(records.filter((r) => r.id !== id));
  await removeLocal(secretStorageKey(id));
  return true;
}

export async function getSecret(id) {
  const blob = await getLocal(secretStorageKey(id), null);
  if (!blob) return null;
  try {
    return await decryptSecret(blob);
  } catch {
    return null;
  }
}

export async function markOutcome(id, outcome) {
  const records = await listKeys();
  const index = records.findIndex((r) => r.id === id);
  if (index < 0) return null;
  records[index] = applyOutcome(records[index], outcome);
  await saveKeys(records);
  return publicView(records[index]);
}

export async function markHealth(id, state, message = '') {
  const records = await listKeys();
  const index = records.findIndex((r) => r.id === id);
  if (index < 0) return null;
  records[index] = normalizeRecord({
    ...records[index],
    cooldownUntil: state === HEALTH.AUTH ? records[index].cooldownUntil : 0,
    health: { state, message, checkedAt: Date.now() },
  });
  await saveKeys(records);
  return publicView(records[index]);
}

/** Resolve the next usable key + secret for a session attempt. */
export async function resolveKey({ providerId, manualKeyId, excludeIds }) {
  const records = await listKeys();
  const { record, reason } = selectKey(records, {
    providerId,
    manualKeyId: manualKeyId || null,
    excludeIds,
  });
  if (!record) return { ok: false, reason, usage: records.map(publicView) };
  const secret = await getSecret(record.id);
  if (!secret) return { ok: false, reason: 'secret-missing', usage: records.map(publicView) };
  return { ok: true, record: publicView(record), secret, reason, usage: records.map(publicView) };
}
