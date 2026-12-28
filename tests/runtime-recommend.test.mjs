import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recommend,
  recommendAll,
  fit,
  memoryBudget,
  scoreModel,
  chooseAutoProfile,
  planRunsFastEnough,
  pickInstalledModel,
  installedModels,
} from '../runtime/src/recommend.js';
import { getModel } from '../runtime/src/registry.js';

/** The six hardware profiles from the specification. */
const PROFILES = {
  weak: {
    cpu: { model: 'Intel Celeron N4020', cores: 2, threads: 2, avx: false, avx2: false },
    gpus: [],
    memory: { totalMb: 8192, freeMb: 6000 },
    os: { platform: 'win32', name: 'Windows', release: '10', arch: 'x64' },
    suggestions: { backend: 'directml' },
  },
  budget: {
    cpu: { model: 'Ryzen 5 3600', cores: 6, threads: 12, avx: true, avx2: true },
    gpus: [{ vendor: 'nvidia', name: 'GTX 1650', vramMb: 4096, vramFreeMb: 3800 }],
    memory: { totalMb: 16384, freeMb: 12000 },
    os: { platform: 'win32', name: 'Windows', release: '11', arch: 'x64' },
    suggestions: { backend: 'cuda' },
  },
  mid: {
    cpu: { model: 'Ryzen 5 5600H', cores: 6, threads: 12, avx: true, avx2: true },
    gpus: [{ vendor: 'nvidia', name: 'RTX 3050 Laptop', vramMb: 6144, vramFreeMb: 5600 }],
    memory: { totalMb: 24576, freeMb: 18000 },
    os: { platform: 'win32', name: 'Windows', release: '11', arch: 'x64' },
    suggestions: { backend: 'cuda' },
  },
  strong: {
    cpu: { model: 'Core i7-11700', cores: 8, threads: 16, avx: true, avx2: true },
    gpus: [{ vendor: 'nvidia', name: 'RTX 3070', vramMb: 8192, vramFreeMb: 7600 }],
    memory: { totalMb: 32768, freeMb: 24000 },
    os: { platform: 'linux', name: 'Linux', release: '6.5', arch: 'x64' },
    suggestions: { backend: 'cuda' },
  },
  pro: {
    cpu: { model: 'Ryzen 9 7950X', cores: 16, threads: 32, avx: true, avx2: true },
    gpus: [{ vendor: 'nvidia', name: 'RTX 4070 Ti', vramMb: 12288, vramFreeMb: 11000 }],
    memory: { totalMb: 65536, freeMb: 50000 },
    os: { platform: 'linux', name: 'Linux', release: '6.5', arch: 'x64' },
    suggestions: { backend: 'cuda' },
  },
  integrated: {
    cpu: { model: 'Apple M2', cores: 8, threads: 8, avx: false, avx2: false },
    gpus: [{ vendor: 'unknown', name: 'Apple M2', vramMb: null }],
    memory: { totalMb: 16384, freeMb: 9000 },
    os: { platform: 'darwin', name: 'macOS', release: '14.2', arch: 'arm64' },
    suggestions: { backend: 'metal' },
  },
};

test('a plan never contains a model that does not fit memory', () => {
  for (const [name, hardware] of Object.entries(PROFILES)) {
    for (const plan of recommendAll(hardware, { targetLang: 'fa', sourceLang: 'en' })) {
      for (const stage of ['stt', 'translate', 'tts']) {
        const item = plan[stage];
        if (!item) continue;
        assert.equal(fit(item.model, hardware).ok, true, `${name}/${plan.profile}/${stage}`);
      }
    }
  }
});

test('the weakest machine still gets a usable plan', () => {
  const plan = recommend(PROFILES.weak, { profile: 'performance', targetLang: 'fa', sourceLang: 'en' });
  assert.equal(plan.ready, true);
  assert.ok(plan.ramMb <= memoryBudget(PROFILES.weak).usableRamMb);
  assert.ok(plan.downloadMb < 2000);
});

test('a strong GPU gets better models than a weak machine', () => {
  const weak = recommend(PROFILES.weak, { profile: 'quality', targetLang: 'fa' });
  const pro = recommend(PROFILES.pro, { profile: 'quality', targetLang: 'fa' });
  assert.ok(
    pro.stt.model.faQuality >= weak.stt.model.faQuality,
    'the pro plan must not be worse for Persian',
  );
  assert.ok(pro.translate.model.downloadMb >= weak.translate.model.downloadMb);
});

test('the profile changes the choice, not the memory rule', () => {
  const fast = recommend(PROFILES.mid, { profile: 'performance', targetLang: 'fa' });
  const quality = recommend(PROFILES.mid, { profile: 'quality', targetLang: 'fa' });
  assert.ok(quality.downloadMb >= fast.downloadMb);
  assert.equal(quality.profile, 'quality');
});

test('Persian output always gets a Persian voice', () => {
  for (const hardware of Object.values(PROFILES)) {
    const plan = recommend(hardware, { profile: 'balanced', targetLang: 'fa' });
    assert.ok(plan.tts, 'a Persian voice must be found');
    assert.ok(plan.tts.model.languages.includes('fa'));
  }
});

test('an unknown target language does not invent a voice', () => {
  const plan = recommend(PROFILES.mid, { profile: 'balanced', targetLang: 'ja', sourceLang: 'en' });
  assert.equal(plan.tts, null);
  assert.ok(plan.warnings.includes('no-voice-for-target'));
});

test('a GPU-only model is not placed on the CPU', () => {
  const qwen7b = getModel('qwen2.5-7b-instruct-q4');
  assert.equal(fit(qwen7b, PROFILES.weak).ok, false);
  assert.equal(fit(qwen7b, PROFILES.pro).ok, true);
  assert.equal(fit(qwen7b, PROFILES.pro).place, 'gpu');
  assert.ok(scoreModel(qwen7b, PROFILES.weak, 'quality') < 0);
});

test('the automatic profile always returns a ready plan', () => {
  for (const [name, hardware] of Object.entries(PROFILES)) {
    const plan = recommend(hardware, { targetLang: 'fa', sourceLang: 'en' });
    assert.equal(plan.requestedProfile, 'auto', name);
    assert.ok(['quality', 'balanced', 'performance'].includes(plan.profile), name);
    assert.equal(plan.ready, true, name);
  }
});

test('a machine with a GPU gets the best quality automatically', () => {
  const auto = chooseAutoProfile(PROFILES.pro, { targetLang: 'fa', sourceLang: 'en' });
  assert.equal(auto.profile, 'quality');
  assert.equal(auto.reason, 'best-quality');
  const plan = recommend(PROFILES.pro, { targetLang: 'fa', sourceLang: 'en' });
  assert.equal(plan.profile, 'quality');
  assert.equal(plan.requestedProfile, 'auto');
});

test('a small laptop keeps the lighter plan, so the dub keeps up', () => {
  const auto = chooseAutoProfile(PROFILES.weak, { targetLang: 'fa', sourceLang: 'en' });
  assert.notEqual(auto.profile, 'quality');
  assert.equal(planRunsFastEnough(auto.plan), true);
});

test('a real benchmark decides the automatic profile', () => {
  const slow = {
    ...PROFILES.pro,
    measured: { 'whisper-large-v3': { rtf: 2.4, stage: 'stt' } },
  };
  const slowAuto = chooseAutoProfile(slow, { targetLang: 'fa', sourceLang: 'en' });
  assert.notEqual(slowAuto.profile, 'quality', 'a slow benchmark must not keep quality');

  const fast = {
    ...PROFILES.pro,
    measured: {
      'whisper-large-v3': { rtf: 0.4, stage: 'stt' },
      'qwen2.5-7b-instruct-q4': { rtf: 0.5, stage: 'translate' },
    },
  };
  const fastAuto = chooseAutoProfile(fast, { targetLang: 'fa', sourceLang: 'en' });
  assert.equal(fastAuto.profile, 'quality');
  assert.equal(fastAuto.reason, 'best-quality');
});

test('an unknown profile name becomes the automatic profile', () => {
  const plan = recommend(PROFILES.mid, { profile: 'turbo', targetLang: 'fa' });
  assert.equal(plan.requestedProfile, 'auto');
});

test('the free memory, not only the total, limits the budget', () => {
  const busy = { ...PROFILES.strong, memory: { totalMb: 32768, freeMb: 2000 } };
  const budget = memoryBudget(busy);
  assert.ok(budget.usableRamMb < 32768 * 0.5);
  const plan = recommend(busy, { profile: 'quality', targetLang: 'fa' });
  assert.ok(plan.ramMb <= 32768 * 0.8);
});

/** An installed.json map for a list of catalogue models, in that order. */
const installedOf = (ids) =>
  Object.fromEntries(ids.map((id) => [id, { id, stage: getModel(id).stage }]));

const SMALL = { ...PROFILES.weak, memory: { totalMb: 4096, freeMb: 3200 } };

test('with several installed translators, the best Persian model wins, not the first entry', () => {
  const first = installedOf(['qwen2.5-1.5b-instruct-q4', 'gemma-3-4b-it-q4']);
  const reversed = installedOf(['gemma-3-4b-it-q4', 'qwen2.5-1.5b-instruct-q4']);
  for (const installed of [first, reversed]) {
    const map = installedModels(installed, PROFILES.weak, { targetLang: 'fa', sourceLang: 'en' });
    assert.equal(map.translate.id, 'gemma-3-4b-it-q4');
  }
  assert.equal(
    pickInstalledModel(first, 'translate', PROFILES.weak, { targetLang: 'fa', sourceLang: 'en' }).id,
    'gemma-3-4b-it-q4',
  );
});

test('an installed translator that does not fit memory is skipped for one that fits', () => {
  const installed = installedOf([
    'qwen2.5-7b-instruct-q4',
    'gemma-3-4b-it-q4',
    'qwen2.5-1.5b-instruct-q4',
  ]);
  // 4 GB RAM, no GPU: 7B (6400 MB) and Gemma (3600 MB) do not fit, 1.5B (2200 MB) fits.
  assert.equal(fit(getModel('gemma-3-4b-it-q4'), SMALL).ok, false);
  const map = installedModels(installed, SMALL, { targetLang: 'fa', sourceLang: 'en' });
  assert.equal(map.translate.id, 'qwen2.5-1.5b-instruct-q4');
});

test('the installed speech model follows quality and memory too', () => {
  const installed = installedOf(['whisper-large-v3-turbo-q5', 'whisper-large-v3']);
  const big = installedModels(installed, PROFILES.weak, { targetLang: 'fa', sourceLang: 'en' });
  assert.equal(big.stt.id, 'whisper-large-v3');
  const small = installedModels(installed, SMALL, { targetLang: 'fa', sourceLang: 'en' });
  assert.equal(small.stt.id, 'whisper-large-v3-turbo-q5');
});

test('the installed voice follows the target language', () => {
  const installed = {
    'piper-en-lessac-medium': { id: 'piper-en-lessac-medium', stage: 'tts' },
    'piper-fa-gyro-medium': { id: 'piper-fa-gyro-medium', stage: 'tts' },
    'piper-fa-ganji-medium': { id: 'piper-fa-ganji-medium', stage: 'tts' },
  };
  const fa = installedModels(installed, PROFILES.weak, { targetLang: 'fa', sourceLang: 'en' });
  assert.ok(['piper-fa-gyro-medium', 'piper-fa-ganji-medium'].includes(fa.tts.id), fa.tts.id);
  assert.equal(fa.tts.id === 'piper-en-lessac-medium', false);
  const en = installedModels(installed, PROFILES.weak, { targetLang: 'en', sourceLang: 'fa' });
  assert.equal(en.tts.id, 'piper-en-lessac-medium');
});

test('when no installed model fits, the smallest one is used instead of nothing', () => {
  const tiny = { ...PROFILES.weak, memory: { totalMb: 2048, freeMb: 1200 } };
  const installed = installedOf(['qwen2.5-1.5b-instruct-q8', 'qwen2.5-1.5b-instruct-q4']);
  assert.equal(fit(getModel('qwen2.5-1.5b-instruct-q4'), tiny).ok, false);
  const map = installedModels(installed, tiny, { targetLang: 'fa' });
  assert.equal(map.translate.id, 'qwen2.5-1.5b-instruct-q4');
});

test('an installed entry outside the catalogue and an empty map do not crash', () => {
  const custom = { 'my-model': { id: 'my-model', stage: 'translate', file: 'x.gguf' } };
  const map = installedModels(custom, PROFILES.weak, { targetLang: 'fa' });
  assert.equal(map.translate.id, 'my-model');
  assert.deepEqual(installedModels({}, PROFILES.weak, { targetLang: 'fa' }), {});
  assert.equal(pickInstalledModel({}, 'translate', PROFILES.weak, { targetLang: 'fa' }), null);
});


test('automatic selection is light on a weak system and large on a strong system', () => {
  const weak = recommend(PROFILES.weak, { profile: 'auto', targetLang: 'fa', sourceLang: 'auto' });
  assert.equal(weak.profile, 'performance');
  assert.equal(weak.stt.model.id, 'tinyasr-en-fa');
  assert.ok(weak.stt.model.downloadMb < 40);
  const strong = recommend(PROFILES.pro, { profile: 'auto', targetLang: 'fa', sourceLang: 'auto' });
  assert.equal(strong.profile, 'quality');
  assert.equal(strong.stt.model.id, 'whisper-large-v3');
  assert.ok(strong.stt.model.downloadMb > 3000);
});


test('the light profile is Telegram TinyASR for English and Persian speech', () => {
  const en = recommend(PROFILES.weak, { profile: 'performance', targetLang: 'fa', sourceLang: 'en' });
  assert.equal(en.stt.model.id, 'tinyasr-en-fa');
  assert.equal(en.stt.model.engine, 'tinyasr');
  assert.ok(en.stt.model.downloadMb <= 32);
  const fa = recommend(PROFILES.weak, { profile: 'performance', targetLang: 'en', sourceLang: 'fa' });
  assert.equal(fa.stt.model.id, 'tinyasr-en-fa');
});

test('TinyASR en-fa is never chosen for another source language', () => {
  const ar = recommend(PROFILES.weak, { profile: 'performance', targetLang: 'fa', sourceLang: 'ar' });
  assert.notEqual(ar.stt.model.id, 'tinyasr-en-fa');
  assert.equal(ar.stt.model.engine, 'whisper.cpp');
});

test('an installed TinyASR model wins in the light profile, Whisper wins for Arabic', () => {
  const installed = installedOf(['whisper-large-v3', 'tinyasr-en-fa']);
  const light = installedModels(installed, PROFILES.weak, {
    targetLang: 'fa', sourceLang: 'en', profile: 'performance',
  });
  assert.equal(light.stt.id, 'tinyasr-en-fa');
  const arabic = installedModels(installed, PROFILES.weak, {
    targetLang: 'fa', sourceLang: 'ar', profile: 'performance',
  });
  assert.equal(arabic.stt.id, 'whisper-large-v3');
});
