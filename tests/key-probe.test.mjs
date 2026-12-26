import test from 'node:test';
import assert from 'node:assert/strict';
import { explainProbeFailure } from '../extension/api-manager/key-probe.js';
import { classifyFailure } from '../extension/api-manager/errors.js';
import { t } from '../extension/core/i18n.js';

test('a blocked country is explained and the key is kept', () => {
  const probe = {
    ok: false,
    error: 'User location is not supported for the API use.',
    kind: classifyFailure({ httpStatus: 400, message: 'User location is not supported for the API use.' }),
  };
  assert.deepEqual(explainProbeFailure(probe), { code: 'region', save: true });
});

test('a rejected key is never saved', () => {
  const probe = {
    ok: false,
    error: 'API key not valid. Please pass a valid API key.',
    kind: classifyFailure({ httpStatus: 400, message: 'API key not valid.' }),
  };
  assert.deepEqual(explainProbeFailure(probe), { code: 'invalid', save: false });
  const denied = { ok: false, error: 'Permission denied', kind: 'auth' };
  assert.deepEqual(explainProbeFailure(denied), { code: 'invalid', save: false });
});

test('a network failure is explained and the key is kept', () => {
  assert.deepEqual(explainProbeFailure({ ok: false, error: 'Failed to fetch' }), {
    code: 'network',
    save: true,
  });
  assert.deepEqual(explainProbeFailure({ ok: false, error: 'network error' }), {
    code: 'network',
    save: true,
  });
});

test('a key with no model is kept so the user can try dubbing', () => {
  assert.deepEqual(explainProbeFailure({ ok: false, error: 'no-usable-model' }), {
    code: 'noModel',
    save: true,
  });
});

test('bad key text is refused before any request', () => {
  for (const error of ['secret-required', 'secret-length', 'secret-whitespace', 'too-many-keys']) {
    assert.deepEqual(explainProbeFailure({ ok: false, error }), { code: 'input', save: false });
  }
});

test('an unknown failure is kept and reported as unknown', () => {
  assert.deepEqual(explainProbeFailure({ ok: false, error: 'HTTP 418' }), {
    code: 'unknown',
    save: true,
  });
  assert.deepEqual(explainProbeFailure({}), { code: 'unknown', save: true });
});

test('every probe reason has a Persian and an English text', () => {
  for (const code of ['region', 'network', 'invalid', 'quota', 'noModel', 'input', 'unknown']) {
    const fa = t(`probe.${code}`, 'fa');
    const en = t(`probe.${code}`, 'en');
    assert.notEqual(fa, `probe.${code}`, `probe.${code} is missing in fa`);
    assert.notEqual(en, `probe.${code}`, `probe.${code} is missing in en`);
    assert.notEqual(fa, en, `probe.${code} is not translated`);
  }
  assert.notEqual(t('msg.keySavedUnchecked', 'fa'), 'msg.keySavedUnchecked');
  assert.notEqual(t('msg.keySavedUnchecked', 'en'), 'msg.keySavedUnchecked');
});
