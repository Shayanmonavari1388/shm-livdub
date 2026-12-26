import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../extension/api-manager/rate-limiter.js';
import {
  backoffDelay,
  classifyFailure,
  retryDecision,
} from '../extension/api-manager/errors.js';
import { FAILURE } from '../extension/core/constants.js';

test('minimum interval blocks the second immediate request', () => {
  const limiter = new RateLimiter({ minIntervalMs: 1000 });
  assert.equal(limiter.check('k', 1000).allowed, true);
  limiter.note('k', 1000);
  const blocked = limiter.check('k', 1200);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'min-interval');
  assert.equal(blocked.waitMs, 800);
  assert.equal(limiter.check('k', 2000).allowed, true);
});

test('per-minute window limits requests and recovers', () => {
  const limiter = new RateLimiter({ perMinute: 2 });
  limiter.note('k', 0);
  limiter.note('k', 1000);
  const blocked = limiter.check('k', 2000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'rpm');
  assert.equal(limiter.check('k', 61000).allowed, true);
});

test('limits are tracked per key', () => {
  const limiter = new RateLimiter({ perMinute: 1 });
  limiter.note('a', 0);
  assert.equal(limiter.check('a', 10).allowed, false);
  assert.equal(limiter.check('b', 10).allowed, true);
});

test('classifyFailure maps status codes', () => {
  assert.equal(classifyFailure({ httpStatus: 401 }), FAILURE.AUTH);
  assert.equal(classifyFailure({ httpStatus: 403 }), FAILURE.AUTH);
  assert.equal(classifyFailure({ httpStatus: 429, message: 'quota exceeded' }), FAILURE.QUOTA);
  assert.equal(classifyFailure({ httpStatus: 429, message: 'too many requests' }), FAILURE.RATE);
  assert.equal(classifyFailure({ httpStatus: 400, message: 'API key not valid' }), FAILURE.AUTH);
  assert.equal(classifyFailure({ httpStatus: 400, message: 'model not found' }), FAILURE.INVALID);
  assert.equal(classifyFailure({ httpStatus: 503 }), FAILURE.TRANSIENT);
  assert.equal(classifyFailure({ closeCode: 1006 }), FAILURE.TRANSIENT);
  assert.equal(classifyFailure({ closeCode: 1008 }), FAILURE.INVALID);
});

test('retry policy never loops on auth or invalid requests', () => {
  assert.deepEqual(retryDecision(FAILURE.AUTH, 1, 3), {
    retry: true,
    rotate: true,
    reason: 'auth',
  });
  assert.equal(retryDecision(FAILURE.INVALID, 1, 3).retry, false);
  assert.equal(retryDecision(FAILURE.QUOTA, 2, 3).rotate, true);
  assert.equal(retryDecision(FAILURE.TRANSIENT, 3, 3).retry, false);
  assert.equal(retryDecision(FAILURE.AUTH, 5, 3).retry, false);
});

test('backoff grows and is capped', () => {
  assert.equal(backoffDelay(1), 700);
  assert.equal(backoffDelay(2), 1400);
  assert.equal(backoffDelay(10), 8000);
});
