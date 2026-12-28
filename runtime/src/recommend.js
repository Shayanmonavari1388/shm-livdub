/**
 * Model recommendation.
 *
 * Picks a speech, translation and voice model for a real hardware report.
 * The score is multi-criteria: quality, Persian quality, language support,
 * speed, memory fit, download size and licence. Parameter count is not used.
 *
 * A model that does not fit memory is never recommended, whatever profile is
 * selected. That is what stops the "Quality" profile from crashing a machine.
 */
import { getModel, listModels, supportsLanguage, commercialStatus } from './registry.js';

export const PROFILES = {
  performance: { quality: 0.15, fa: 0.1, speed: 0.6, size: 0.15 },
  balanced: { quality: 0.4, fa: 0.2, speed: 0.25, size: 0.15 },
  quality: { quality: 0.55, fa: 0.3, speed: 0.05, size: 0.1 },
};

/**
 * `auto` is not a scoring profile. It means "pick the best profile that still
 * runs at a usable speed on this machine", so the user never has to choose.
 */
export const AUTO_PROFILE = 'auto';
export const PROFILE_NAMES = [AUTO_PROFILE, 'quality', 'balanced', 'performance'];

/** True when no chosen stage is estimated as slow. */
export function planRunsFastEnough(plan) {
  if (!plan || !plan.ready) return false;
  return !['stt', 'translate'].some(
    (stage) => plan[stage] && plan[stage].latency === 'slow',
  );
}

/** Above this real-time factor the engine cannot keep up with live audio. */
export const MAX_REALTIME_FACTOR = 1.2;

/** The measured speed of one model on this machine, or null. */
export function measuredModel(hardware, modelId) {
  const measured = (hardware && hardware.measured) || null;
  const entry = measured && modelId ? measured[modelId] : null;
  if (!entry) return null;
  const rtf = Number(entry.rtf);
  return Number.isFinite(rtf) ? { ...entry, rtf } : null;
}

/** The first stage of a plan that a real benchmark marks as too slow. */
export function slowStageFromBenchmark(plan, hardware) {
  for (const stage of ['stt', 'translate']) {
    const item = plan && plan[stage];
    const measured = item ? measuredModel(hardware, item.model.id) : null;
    if (measured && measured.rtf > MAX_REALTIME_FACTOR) {
      return { stage, modelId: item.model.id, rtf: measured.rtf };
    }
  }
  return null;
}

/** A laptop with a small CPU and no GPU gets the lighter speech model. */
export function smallMachine(hardware) {
  const cpu = (hardware && hardware.cpu) || {};
  const cores = cpu.cores || cpu.threads || 0;
  return !bestGpu(hardware) && cores > 0 && cores <= 4;
}

/**
 * Automatic profile: the best quality that really runs here.
 *
 * A benchmark of the warm engines wins over any estimate, because only the
 * benchmark knows how fast this CPU is. Without a benchmark the size estimate
 * decides, and then a small machine skips the heavy speech model.
 */
export function chooseAutoProfile(hardware, options = {}) {
  let skipped = null;
  for (const profile of ['quality', 'balanced', 'performance']) {
    const plan = recommend(hardware, { ...options, profile });
    if (!plan.ready) continue;
    const slow = slowStageFromBenchmark(plan, hardware);
    if (slow) {
      skipped = slow;
      continue;
    }
    const measured = ['stt', 'translate'].some(
      (stage) => plan[stage] && measuredModel(hardware, plan[stage].model.id),
    );
    // On a small machine the size estimate is the only guard against a dub
    // that falls behind the video, so a plan marked slow is skipped.
    if (!measured && smallMachine(hardware) && !planRunsFastEnough(plan)) continue;
    return {
      profile,
      plan,
      reason: profile === 'quality' ? 'best-quality' : skipped ? 'measured-slow' : 'fallback',
    };
  }
  const plan = recommend(hardware, { ...options, profile: 'performance' });
  return { profile: 'performance', plan, reason: plan.ready ? (skipped ? 'measured-slow' : 'fallback') : 'no-fit' };
}

const SPEED_VALUE = { fast: 1, medium: 0.6, slow: 0.3 };

/** Rough speed class of a model on its own, from its real download size. */
export function baseLatency(model) {
  if (model.stage === 'tts' || model.stage === 'vad') return 'fast';
  const mb = model.downloadMb || 0;
  if (model.stage === 'stt') return mb >= 2500 ? 'slow' : mb > 600 ? 'medium' : 'fast';
  return mb >= 3500 ? 'slow' : mb > 1200 ? 'medium' : 'fast';
}

/** How much the machine speeds a model up or slows it down. */
export function speedFactor(hardware, place) {
  const cpu = (hardware && hardware.cpu) || {};
  const cores = cpu.cores || cpu.threads || 4;
  let factor = 1;
  if (cores <= 2) factor *= 0.5;
  else if (cores <= 4) factor *= 0.75;
  if (!cpu.avx2) factor *= 0.85;
  if (place === 'gpu') factor *= 1.6;
  return factor;
}

/** Continuous speed score: 1 is instant, 0 is unusable. */
export function speedScore(model, hardware, place) {
  const base = SPEED_VALUE[baseLatency(model)] || 0.5;
  return Math.max(0.05, Math.min(1, base * speedFactor(hardware, place)));
}
const MEMORY_HEADROOM = 0.8; // leave 20% of RAM for Chrome and the OS
const VRAM_HEADROOM = 0.85;
const LICENCE_VALUE = { approved: 1, 'per-voice': 0.8, unverified: 0.4, 'private-only': 0 };

/** Best GPU of the machine, or null. */
export function bestGpu(hardware) {
  const gpus = (hardware && hardware.gpus) || [];
  const usable = gpus.filter((gpu) => gpu.vramMb);
  if (!usable.length) return gpus[0] || null;
  return usable.reduce((best, gpu) => (gpu.vramMb > best.vramMb ? gpu : best), usable[0]);
}

/** Memory the runtime may use. Free memory first, with a headroom on total. */
export function memoryBudget(hardware) {
  const totalMb = (hardware && hardware.memory && hardware.memory.totalMb) || 0;
  const freeMb = (hardware && hardware.memory && hardware.memory.freeMb) || totalMb;
  const usableRamMb = Math.floor(Math.min(totalMb * MEMORY_HEADROOM, Math.max(freeMb, totalMb * 0.4)));
  const gpu = bestGpu(hardware);
  const usableVramMb = gpu && gpu.vramMb ? Math.floor(gpu.vramMb * VRAM_HEADROOM) : 0;
  return { usableRamMb, usableVramMb, gpu };
}

/**
 * Can this model run here?
 * GPU placement keeps the weights in VRAM and only a small part in RAM.
 */
export function fit(model, hardware) {
  const budget = memoryBudget(hardware);
  const backend = (hardware && hardware.suggestions && hardware.suggestions.backend) || 'cpu';
  const onGpu =
    Boolean(budget.gpu) &&
    model.gpu &&
    backend !== 'cpu' &&
    backend !== 'cpu-avx2' &&
    budget.usableVramMb >= model.vramMb;

  if (onGpu) {
    const ramNeed = Math.round(model.ramMb * 0.4);
    if (ramNeed > budget.usableRamMb) {
      return { ok: false, place: 'gpu', reason: 'not-enough-ram', ramNeed };
    }
    return { ok: true, place: 'gpu', ramNeed, vramNeed: model.vramMb };
  }

  if (!model.cpu) {
    return { ok: false, place: 'cpu', reason: 'needs-gpu', ramNeed: model.ramMb };
  }
  if (model.ramMb > budget.usableRamMb) {
    return { ok: false, place: 'cpu', reason: 'not-enough-ram', ramNeed: model.ramMb };
  }
  return { ok: true, place: 'cpu', ramNeed: model.ramMb, vramNeed: 0 };
}

/** Latency class for the UI, measured from the continuous speed score. */
export function expectedLatency(model, place, hardware) {
  const score = speedScore(model, hardware, place);
  if (score >= 0.7) return 'fast';
  if (score >= 0.35) return 'medium';
  return 'slow';
}

function licenceValue(model) {
  const status = commercialStatus(model);
  return LICENCE_VALUE[status] === undefined ? 0.4 : LICENCE_VALUE[status];
}

export function scoreModel(model, hardware, profileName = 'balanced', context = {}) {
  const weights = PROFILES[profileName] || PROFILES.balanced;
  const placed = fit(model, hardware);
  if (!placed.ok) return -1;

  const quality = (model.faQuality || 0) / 5;
  // Speech recognition hears the source language. A small language pack such
  // as Telegram TinyASR en-fa must never be chosen for another source, even
  // when the dubbing target is Persian.
  if (
    model.stage === 'stt' &&
    context.sourceLang &&
    context.sourceLang !== 'auto' &&
    !supportsLanguage(model, context.sourceLang)
  ) {
    return -1;
  }
  const languageBonus =
    model.stage === 'stt'
      ? context.sourceLang && context.sourceLang !== 'auto'
        ? 1
        : model.languages.includes('multi')
          ? 1
          : 0.9
      : context.targetLang && supportsLanguage(model, context.targetLang)
        ? 1
        : context.sourceLang && context.sourceLang !== 'auto' && supportsLanguage(model, context.sourceLang)
          ? 0.7
          : context.targetLang || context.sourceLang
            ? 0
            : 1;
  const faNeed = Boolean(context.targetLang === 'fa' || context.sourceLang === 'fa' || context.needFa);
  const sizeScore = 1 - Math.min(1, model.downloadMb / 8000);

  const qualityScore = (quality * 0.65 + licenceValue(model) * 0.2 + languageBonus * 0.15) * languageBonus;
  const faScore = faNeed ? (model.faQuality || 0) / 5 : languageBonus;
  const speed = speedScore(model, hardware, placed.place);

  const lightBonus =
    profileName === 'performance' && model.engine === 'tinyasr' ? 0.25 : 0;
  return (
    qualityScore * weights.quality +
    faScore * weights.fa +
    speed * weights.speed +
    sizeScore * weights.size +
    lightBonus
  );
}

/** Best model of one stage for a profile, or null. */
export function pickForStage(hardware, stage, profileName, context = {}) {
  const candidates = listModels({ stage, installable: true })
    .map((model) => ({ model, score: scoreModel(model, hardware, profileName, context) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score);
  return candidates.length ? candidates[0] : null;
}

function ttsCandidates(hardware, profileName, context) {
  const targetLang = context.targetLang;
  const list = listModels({ stage: 'tts', installable: true }).filter((model) =>
    supportsLanguage(model, targetLang || 'fa'),
  );
  return list
    .map((model) => ({ model, score: scoreModel(model, hardware, profileName, context) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score);
}

const RUNTIME_STAGES = ['stt', 'translate', 'tts'];

/**
 * Pick the installed model of one stage for this machine.
 *
 * Several models of one stage can be installed at the same time. The order of
 * installed.json is only installation order, so the choice comes from the
 * catalogue: a model that fits this machine's memory first, a model for the
 * target language first, then the best Persian quality, then the best score.
 * When no installed model fits, the smallest one is returned so the runtime
 * still reports a real engine result instead of a missing model.
 */
export function pickInstalledModel(installed, stage, hardware = null, context = {}) {
  const targetLang = context.targetLang || 'fa';
  const sourceLang = context.sourceLang || 'auto';
  const needFa = context.needFa !== undefined ? Boolean(context.needFa) : targetLang === 'fa' || sourceLang === 'fa';
  const rows = Object.entries(installed || {})
    .filter(([, value]) => value && value.stage === stage)
    .map(([id, value], order) => {
      const registered = getModel(id);
      const model = registered || { id, ...value };
      const known = Boolean(registered);
      const fits = known && hardware ? fit(model, hardware).ok : true;
      const supported =
        !known ||
        (stage === 'stt'
          ? sourceLang === 'auto' || supportsLanguage(model, sourceLang)
          : !targetLang || supportsLanguage(model, targetLang));
      return {
        id,
        order,
        model,
        fits,
        supported,
        quality: needFa ? Number(model.faQuality) || 0 : 0,
        score:
          known && hardware
            ? scoreModel(model, hardware, context.profile || 'balanced', { targetLang, sourceLang, needFa })
            : 0,
        ramMb: Number(model.ramMb) || 0,
      };
    });
  if (!rows.length) return null;
  const fitting = rows.filter((row) => row.fits);
  if (fitting.length) {
    const supported = fitting.filter((row) => row.supported);
    const pool = supported.length ? supported : fitting;
    if (context.profile === 'performance') {
      // The light profile means the light model, even when a larger Whisper
      // model from an earlier install is still on disk.
      pool.sort(
        (a, b) =>
          (a.model.downloadMb || 0) - (b.model.downloadMb || 0) ||
          b.score - a.score ||
          a.order - b.order,
      );
      return pool[0].model;
    }
    pool.sort(
      (a, b) =>
        Number(b.supported) - Number(a.supported) ||
        b.quality - a.quality ||
        b.score - a.score ||
        a.ramMb - b.ramMb ||
        a.order - b.order,
    );
    return pool[0].model;
  }
  rows.sort(
    (a, b) =>
      a.ramMb - b.ramMb ||
      Number(b.supported) - Number(a.supported) ||
      b.quality - a.quality ||
      a.order - b.order,
  );
  return rows[0].model;
}

/** The model the runtime uses for each stage, chosen from installed.json. */
export function installedModels(installed, hardware = null, context = {}) {
  const map = {};
  for (const stage of RUNTIME_STAGES) {
    const model = pickInstalledModel(installed, stage, hardware, context);
    if (model) map[stage] = model;
  }
  return map;
}

/**
 * Full plan for one profile.
 * @returns {{profile, stt, translate, tts, downloadMb, ramMb, vramMb, warnings, ready}}
 */
export function recommend(hardware, options = {}) {
  const requested = PROFILE_NAMES.includes(options.profile) ? options.profile : AUTO_PROFILE;
  if (requested === AUTO_PROFILE) {
    // Resolve once here, so every caller of `recommend` gets a real plan.
    const auto = chooseAutoProfile(hardware, options);
    return { ...auto.plan, requestedProfile: AUTO_PROFILE, autoReason: auto.reason };
  }
  const profileName = requested;
  const sourceLang = options.sourceLang || 'auto';
  const targetLang = options.targetLang || 'fa';
  const context = { sourceLang, targetLang, needFa: targetLang === 'fa' || sourceLang === 'fa' };
  const warnings = [];

  const stt = pickForStage(hardware, 'stt', profileName, context);
  const translate = pickForStage(hardware, 'translate', profileName, context);
  const ttsList = ttsCandidates(hardware, profileName, context);
  const tts = ttsList.length ? ttsList[0] : null;

  if (!tts) warnings.push('no-voice-for-target');
  if (targetLang === 'fa' && !tts) warnings.push('no-persian-voice-found');
  if (!stt) warnings.push('no-speech-model-fits');
  if (!translate) warnings.push('no-translation-model-fits');
  if (stt && stt.model.faQuality <= 1 && context.needFa) {
    warnings.push('weak-persian-speech-model');
  }
  if (translate && translate.model.faQuality <= 2 && context.needFa) {
    warnings.push('weak-persian-translation');
  }

  const chosen = [stt, translate, tts].filter(Boolean).map((item) => item.model);
  const downloadMb = chosen.reduce((sum, model) => sum + model.downloadMb, 0);
  // The runtime runs one model per step in its own process, so the peak is the
  // largest model, not the sum of all three.
  const ramMb = chosen.reduce((peak, model) => {
    const placed = fit(model, hardware);
    return Math.max(peak, placed.ok ? placed.ramNeed : model.ramMb);
  }, 0);
  const vramMb = chosen.reduce((peak, model) => {
    const placed = fit(model, hardware);
    return Math.max(peak, placed.ok ? placed.vramNeed : 0);
  }, 0);

  const budget = memoryBudget(hardware);
  if (ramMb > budget.usableRamMb) warnings.push('plan-exceeds-ram');

  return {
    profile: profileName,
    stt: stt ? { ...stt, latency: expectedLatency(stt.model, fit(stt.model, hardware).place, hardware), place: fit(stt.model, hardware).place } : null,
    translate: translate
      ? { ...translate, latency: expectedLatency(translate.model, fit(translate.model, hardware).place, hardware), place: fit(translate.model, hardware).place }
      : null,
    tts: tts
      ? { ...tts, latency: expectedLatency(tts.model, fit(tts.model, hardware).place, hardware), place: fit(tts.model, hardware).place }
      : null,
    downloadMb,
    ramMb,
    vramMb,
    diskMb: downloadMb + 500,
    warnings,
    ready: Boolean(stt && translate && tts),
  };
}

/** The plans the install screen shows. The automatic plan comes first. */
export function recommendAll(hardware, options = {}) {
  return [...PROFILE_NAMES].map((profile) => recommend(hardware, { ...options, profile }));
}
