import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODELS,
  STAGES,
  SIZE_CLASSES,
  listModels,
  getModel,
  catalogue,
  sizeClass,
  qualityClass,
  commercialStatus,
  validateRegistry,
  supportsLanguage,
} from '../runtime/src/registry.js';

test('every catalogue entry has the facts a buyer needs', () => {
  assert.deepEqual(validateRegistry(), []);
  assert.ok(MODELS.length >= 24);
});

test('size classes follow the documented limits', () => {
  assert.deepEqual(SIZE_CLASSES, ['small', 'medium', 'large', 'huge']);
  assert.equal(sizeClass({ downloadMb: 74 }), 'small');
  assert.equal(sizeClass({ downloadMb: 600 }), 'small');
  assert.equal(sizeClass({ downloadMb: 601 }), 'medium');
  assert.equal(sizeClass({ downloadMb: 2000 }), 'medium');
  assert.equal(sizeClass({ downloadMb: 2001 }), 'large');
  assert.equal(sizeClass({ downloadMb: 6000 }), 'large');
  assert.equal(sizeClass({ downloadMb: 6001 }), 'huge');
  assert.equal(sizeClass(null), 'small');
});

test('quality classes follow the Persian quality label', () => {
  assert.equal(qualityClass({ faQuality: 1 }), 'basic');
  assert.equal(qualityClass({ faQuality: 3 }), 'good');
  assert.equal(qualityClass({ faQuality: 4 }), 'high');
  assert.equal(qualityClass({ faQuality: 5 }), 'best');
  assert.equal(qualityClass({}), 'basic');
});

test('the catalogue is grouped by stage from the smallest download up', () => {
  const groups = catalogue();
  for (const stage of STAGES) {
    assert.ok(groups[stage].length > 0, `no catalogue rows for ${stage}`);
    const sizes = groups[stage].map((model) => model.downloadMb);
    assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b), `${stage} is not sorted by size`);
    for (const row of groups[stage]) {
      assert.ok(SIZE_CLASSES.includes(row.sizeClass), `${row.id} size class`);
      assert.equal(row.sizeClass, sizeClass(row));
      assert.ok(row.qualityClass);
    }
  }
  for (const stage of ['stt', 'translate']) {
    const classes = new Set(groups[stage].filter((row) => row.installable).map((row) => row.sizeClass));
    assert.ok(classes.size >= 2, `${stage} has no size choice`);
  }
});

test('every Persian voice that works with piper 1.2 is installable', () => {
  for (const id of [
    'piper-fa-gyro-medium',
    'piper-fa-ganji-medium',
    'piper-fa-ganji-adabi-medium',
    'piper-fa-reza-ibrahim-medium',
  ]) {
    const model = getModel(id);
    assert.ok(model, `${id} is missing`);
    assert.equal(model.installable, true, `${id} is not installable`);
    assert.equal(supportsLanguage(model, 'fa'), true, `${id} has no Persian`);
  }
});

test('the new speech and translation models are installable', () => {
  for (const id of [
    'whisper-tiny',
    'whisper-large-v3-turbo-q5',
    'whisper-large-v3-turbo-q8',
    'qwen2.5-1.5b-instruct-q8',
    'qwen2.5-7b-instruct-q3',
    'qwen2.5-14b-instruct-q4',
    'gemma-3-4b-it-q4',
  ]) {
    const model = getModel(id);
    assert.ok(model, `${id} is missing`);
    assert.equal(model.installable, true, `${id} is not installable`);
  }
});

test('Qwen2.5 3B and 7B are weak for Persian after the video test', () => {
  for (const id of [
    'qwen2.5-3b-instruct-q4',
    'qwen2.5-7b-instruct-q3',
    'qwen2.5-7b-instruct-q4',
    'qwen2.5-14b-instruct-q4',
  ]) {
    const model = getModel(id);
    assert.ok(model, `${id} is missing`);
    assert.equal(model.faQuality, 2, `${id} Persian quality`);
    assert.equal(qualityClass(model), 'basic', `${id} quality class`);
  }
  assert.equal(getModel('gemma-3-4b-it-q4').faQuality, 5);
  assert.equal(getModel('gemma-3-4b-it-q4').notes.includes('Tested better'), true);
});

test('stages cover speech, translation, voice and VAD', () => {
  for (const stage of STAGES) {
    const entries = listModels({ stage });
    assert.ok(entries.length > 0, `no model for ${stage}`);
  }
});

test('an unclear weight licence is never shown as commercially approved', () => {
  for (const model of MODELS) {
    if (!model.weightsLicense || /unclear|check|see /i.test(model.weightsLicense)) {
      assert.notEqual(commercialStatus(model), 'approved', model.id);
    }
  }
});

test('non-commercial weights stay out of commercial use', () => {
  assert.equal(commercialStatus(getModel('nllb-200-distilled-600m')), 'private-only');
  assert.equal(commercialStatus(getModel('xtts-v2')), 'private-only');
  assert.equal(commercialStatus(getModel('whisper-large-v3')), 'approved');
  assert.equal(commercialStatus(getModel('piper-fa-gyro-medium')), 'per-voice');
});

test('models without a Persian voice are not sold as Persian TTS', () => {
  const melo = getModel('melotts');
  assert.equal(supportsLanguage(melo, 'fa'), false);
  const piper = getModel('piper-fa-gyro-medium');
  assert.equal(supportsLanguage(piper, 'fa'), true);
  assert.equal(supportsLanguage(piper, 'en'), false);
});

test('only models the runtime can really download are installable', () => {
  for (const model of listModels({ installable: true })) {
    assert.ok(model.file, `${model.id} is installable without a file`);
    assert.match(model.url, /^https:\/\//);
    assert.ok(model.downloadMb > 0);
  }
  // The Python-only paths stay visible but not installable.
  assert.equal(getModel('faster-whisper-large-v3').installable, false);
  assert.equal(getModel('madlad400-3b-mt').installable, false);
});

test('a missing model is null, not a crash', () => {
  assert.equal(getModel('does-not-exist'), null);
});


test('Telegram TinyASR is the light installable speech model', () => {
  const model = getModel('tinyasr-en-fa');
  assert.ok(model, 'tinyasr-en-fa is missing');
  assert.equal(model.engine, 'tinyasr');
  assert.equal(model.installable, true);
  assert.ok(model.downloadMb <= 32, `download is ${model.downloadMb} MB`);
  assert.ok(model.ramMb <= 128);
  assert.deepEqual(model.languages, ['en', 'fa']);
  assert.equal(model.codeLicense, 'GPL-3.0-or-later');
  assert.equal(model.weightsLicense, 'GPL-3.0-or-later');
  assert.match(model.url, /TelegramMessenger\/TinyASR/);
  assert.equal(model.extraFiles[0].runtimeFile, 'silero_vad.onnx');
});
