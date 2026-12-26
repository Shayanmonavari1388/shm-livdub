/**
 * Engine plan: which stage runs where.
 *
 *   online  - every stage uses the online provider (Gemini Live or a cascade)
 *   local   - every stage runs on the local runtime, fully offline
 *   hybrid  - each stage is chosen separately
 *
 * The plan is pure data, so the popup, the options page, the service worker
 * and the providers all agree on one rule set.
 */
import { PROVIDER_IDS } from './constants.js';

export const ENGINE_MODES = ['online', 'local', 'hybrid'];
export const ENGINE_STAGES = ['stt', 'translate', 'tts'];
export const STAGE_OWNERS = ['online', 'local'];

function owner(value, fallback) {
  return STAGE_OWNERS.includes(value) ? value : fallback;
}

/**
 * @param {object} settings
 * @returns {{mode:string, stages:{stt:string,translate:string,tts:string},
 *            providerId:string, keyProviderId:string, needsKey:boolean,
 *            usesLocal:boolean, usesOnline:boolean, ttsOnline:boolean}}
 */
export function resolveEnginePlan(settings) {
  const engine = (settings && settings.engine) || {};
  const mode = ENGINE_MODES.includes(engine.mode) ? engine.mode : 'online';

  let stages;
  if (mode === 'local') {
    stages = { stt: 'local', translate: 'local', tts: 'local' };
  } else if (mode === 'hybrid') {
    const chosen = engine.stages || {};
    stages = {
      stt: owner(chosen.stt, 'local'),
      translate: owner(chosen.translate, 'local'),
      tts: owner(chosen.tts, 'local'),
    };
  } else {
    stages = { stt: 'online', translate: 'online', tts: 'online' };
  }

  const usesLocal = ENGINE_STAGES.some((stage) => stages[stage] === 'local');
  const usesOnline = ENGINE_STAGES.some((stage) => stages[stage] === 'online');
  // An online-only plan must never point at the local provider, even if an old
  // stored setting says so.
  const onlineProvider =
    settings.session.providerId === PROVIDER_IDS.LOCAL_CASCADE
      ? PROVIDER_IDS.LIVE_TRANSLATE
      : settings.session.providerId;
  // A hybrid plan that only keeps the voice local still needs the local socket
  // provider, because the audio pipeline lives there.
  const providerId = usesLocal ? PROVIDER_IDS.LOCAL_CASCADE : onlineProvider;

  return {
    mode,
    stages,
    providerId,
    keyProviderId: onlineProvider,
    needsKey: usesOnline,
    usesLocal,
    usesOnline,
    ttsOnline: stages.tts === 'online',
    translateOnline: stages.translate === 'online',
    sttOnline: stages.stt === 'online',
  };
}

/** Short text for the popup and the options page. */
export function describePlan(plan, labels = {}) {
  const fa = labels.fa || {};
  const name = (stage) => (stage === 'local' ? fa.local || 'local' : fa.online || 'online');
  if (plan.mode === 'online') return name('online');
  if (plan.mode === 'local') return name('local');
  return ENGINE_STAGES.map((stage) => `${stage}:${name(plan.stages[stage])}`).join(' · ');
}
