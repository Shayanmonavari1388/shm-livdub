/** Map provider/network failures to the small set of kinds the key manager uses. */
import { FAILURE } from '../core/constants.js';

const AUTH_HINTS = [
  'api key not valid',
  'api_key_invalid',
  'invalid api key',
  'permission denied',
  'unauthorized',
  'invalid_argument: api key',
  'consumer_suspended',
  'service_disabled',
];
const QUOTA_HINTS = [
  'quota',
  'resource_exhausted',
  'exceeded your current quota',
  'billing',
  'insufficient_quota',
];
const RATE_HINTS = ['rate limit', 'too many requests', 'rate_limit_exceeded', 'requests per minute'];
const MODEL_HINTS = ['not found', 'is not supported', 'does not support', 'unknown name', 'unsupported'];
const REGION_HINTS = ['location is not supported', 'user location is not supported', 'failed_precondition'];

function textOf({ message, reason, body }) {
  return `${reason || ''} ${message || ''} ${typeof body === 'string' ? body : JSON.stringify(body || '')}`.toLowerCase();
}

/**
 * @param {{httpStatus?: number, reason?: string, message?: string, body?: any, closeCode?: number}} input
 * @returns {string} a FAILURE value
 */
export function classifyFailure(input = {}) {
  const { httpStatus, closeCode } = input;
  const text = textOf(input);

  if (closeCode === 1008 || closeCode === 1007) return FAILURE.INVALID;
  if (httpStatus === 401 || httpStatus === 403) return FAILURE.AUTH;

  // Body text decides when the status alone is ambiguous (mostly 400/429).
  if (AUTH_HINTS.some((h) => text.includes(h))) return FAILURE.AUTH;
  if (REGION_HINTS.some((h) => text.includes(h))) return FAILURE.AUTH;
  if (QUOTA_HINTS.some((h) => text.includes(h))) return FAILURE.QUOTA;
  if (RATE_HINTS.some((h) => text.includes(h))) return FAILURE.RATE;

  if (httpStatus === 429) return FAILURE.RATE;
  if (httpStatus === 400 || httpStatus === 404) return FAILURE.INVALID;
  if (httpStatus >= 500) return FAILURE.TRANSIENT;
  if (MODEL_HINTS.some((h) => text.includes(h))) return FAILURE.INVALID;

  if (closeCode && closeCode !== 1000 && closeCode !== 1001) return FAILURE.TRANSIENT;
  if (typeof httpStatus === 'number' && httpStatus > 0) return FAILURE.UNKNOWN;
  return FAILURE.TRANSIENT;
}

/** Retry policy: should another attempt start, and with which key? */
export function retryDecision(kind, attempt, maxAttempts) {
  if (attempt >= maxAttempts) return { retry: false, rotate: false, reason: 'max-attempts' };
  switch (kind) {
    case FAILURE.AUTH:
      return { retry: true, rotate: true, reason: 'auth' };
    case FAILURE.QUOTA:
      return { retry: true, rotate: true, reason: 'quota' };
    case FAILURE.RATE:
      return { retry: true, rotate: false, reason: 'rate' };
    case FAILURE.TRANSIENT:
      return { retry: true, rotate: false, reason: 'transient' };
    case FAILURE.INVALID:
    case FAILURE.CONFIG:
      return { retry: false, rotate: false, reason: 'fatal' };
    default:
      return { retry: attempt < Math.min(maxAttempts, 2), rotate: false, reason: 'unknown' };
  }
}

export function backoffDelay(attempt, baseMs = 700, maxMs = 8000) {
  const delay = baseMs * Math.pow(2, Math.max(0, attempt - 1));
  return Math.min(maxMs, delay);
}
