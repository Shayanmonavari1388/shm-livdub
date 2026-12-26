import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOutcome,
  isKeyUsable,
  normalizeRecord,
  scoreKey,
  selectKey,
} from '../extension/api-manager/key-manager.js';
import { FAILURE, HEALTH } from '../extension/core/constants.js';

const NOW = 1_700_000_000_000;

function make(id, overrides = {}) {
  return normalizeRecord({
    id,
    name: id,
    providerId: 'gemini-live-translate',
    model: 'gemini-3.5-live-translate-preview',
    ...overrides,
  });
}

test('normalizeRecord fills defaults and keeps ids', () => {
  const record = normalizeRecord({ name: ' primary ' });
  assert.equal(record.name, 'primary');
  assert.equal(record.enabled, true);
  assert.equal(record.health.state, HEALTH.UNKNOWN);
  assert.ok(record.id.startsWith('key_'));
});

test('selection prefers healthy keys and spreads load', () => {
  const a = make('a', { lastUsedAt: NOW - 5000 });
  const b = make('b', { lastUsedAt: NOW - 1000 });
  a.health.state = HEALTH.OK;
  b.health.state = HEALTH.OK;
  const first = selectKey([a, b], { providerId: 'gemini-live-translate', now: NOW });
  assert.equal(first.record.id, 'a', 'least recently used key wins');
  b.lastUsedAt = NOW - 9000;
  const second = selectKey([a, b], { providerId: 'gemini-live-translate', now: NOW });
  assert.equal(second.record.id, 'b');
});

test('manual selection wins when the key is usable', () => {
  const a = make('a');
  const b = make('b');
  a.health.state = HEALTH.OK;
  b.health.state = HEALTH.OK;
  const result = selectKey([a, b], { manualKeyId: 'b', now: NOW });
  assert.equal(result.record.id, 'b');
  assert.equal(result.reason, 'manual');
});

test('auth failure disables a key and it is skipped', () => {
  const key = make('a');
  const failed = applyOutcome(key, {
    ok: false,
    failure: FAILURE.AUTH,
    message: 'API key not valid',
    now: NOW,
  });
  assert.equal(failed.health.state, HEALTH.AUTH);
  assert.equal(isKeyUsable(failed, NOW), false);
  const result = selectKey([failed], { now: NOW });
  assert.equal(result.record, null);
  assert.equal(result.reason, 'all-keys-invalid');
});

test('quota failure sets a cooldown and rotates to another key', () => {
  const a = make('a');
  const b = make('b');
  a.health.state = HEALTH.OK;
  b.health.state = HEALTH.OK;
  a.lastUsedAt = 0;
  b.lastUsedAt = 1;
  const quota = applyOutcome(a, {
    ok: false,
    failure: FAILURE.QUOTA,
    message: 'quota exceeded',
    now: NOW,
    cooldownMs: 60000,
  });
  assert.ok(quota.cooldownUntil > NOW);
  assert.equal(isKeyUsable(quota, NOW), false);
  const result = selectKey([quota, b], { now: NOW });
  assert.equal(result.record.id, 'b');
  const cooling = selectKey([quota, b], { now: NOW, excludeIds: ['b'] });
  assert.equal(cooling.record, null);
  assert.equal(cooling.reason, 'all-keys-cooling');
});

test('success clears failures and accumulates usage', () => {
  const key = make('a', { failures: 3, cooldownUntil: NOW + 10000 });
  const next = applyOutcome(key, {
    ok: true,
    now: NOW,
    usage: { minutes: 1.5 },
  });
  assert.equal(next.failures, 0);
  assert.equal(next.successes, 1);
  assert.equal(next.cooldownUntil, 0);
  assert.equal(next.health.state, HEALTH.OK);
  assert.equal(next.usage.requests, 1);
  assert.equal(next.usage.minutes, 1.5);
});

test('disabled keys are never selected', () => {
  const key = make('a', { enabled: false });
  const result = selectKey([key], { now: NOW });
  assert.equal(result.record, null);
  assert.equal(result.reason, 'no-keys');
});

test('provider filter reports a clear reason', () => {
  const key = make('a', { providerId: 'gemini-cascade' });
  const result = selectKey([key], { providerId: 'gemini-live-translate', now: NOW });
  assert.equal(result.record, null);
  assert.equal(result.reason, 'no-key-for-provider');
});

test('excludeIds skip already failed keys', () => {
  const a = make('a');
  const b = make('b');
  const result = selectKey([a, b], { now: NOW, excludeIds: ['a'] });
  assert.equal(result.record.id, 'b');
});

test('score ranks ok before unknown before error', () => {
  const ok = make('ok');
  ok.health.state = HEALTH.OK;
  const unknown = make('unknown');
  const error = make('error');
  error.health.state = HEALTH.ERROR;
  assert.ok(scoreKey(ok, NOW) < scoreKey(unknown, NOW));
  assert.ok(scoreKey(unknown, NOW) < scoreKey(error, NOW));
});
