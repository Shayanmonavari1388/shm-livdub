/**
 * Automatic provider and model detection for a new Gemini key.
 *
 * The user pastes only the key. The extension reads the model list that the
 * key is allowed to use and picks a provider + model from that list. Nothing
 * is guessed: a model is used only when the API reports it for this key.
 */
import { PROVIDER_IDS } from '../core/constants.js';

const LIVE_METHOD = 'bidiGenerateContent';
const TEXT_METHOD = 'generateContent';

/** Order of preference inside the models a key can really use. */
const LIVE_PREFERENCE = [/live-translate/i, /native-audio/i, /-live/i];
const TEXT_PREFERENCE = [/^gemini-2\.5-flash$/, /flash/i, /pro/i];

function firstMatch(models, patterns) {
  for (const pattern of patterns) {
    const hit = models.find((m) => pattern.test(m.name));
    if (hit) return hit;
  }
  return models[0] || null;
}

function supports(model, method) {
  return Boolean(model && Array.isArray(model.methods) && model.methods.includes(method));
}

/**
 * @param {Array<{name:string, methods:string[]}>} models from gemini-client listModels
 * @returns {{providerId:string, model:string, live:boolean, usable:string[]}|null}
 */
export function detectProvider(models) {
  const list = (Array.isArray(models) ? models : []).filter((m) => m && m.name);

  const live = list.filter((m) => supports(m, LIVE_METHOD));
  if (live.length) {
    const model = firstMatch(live, LIVE_PREFERENCE);
    const providerId = /live-translate/i.test(model.name)
      ? PROVIDER_IDS.LIVE_TRANSLATE
      : PROVIDER_IDS.LIVE_CONVERSATIONAL;
    return { providerId, model: model.name, live: true, usable: live.map((m) => m.name) };
  }

  const text = list.filter((m) => supports(m, TEXT_METHOD));
  if (text.length) {
    const model = firstMatch(text, TEXT_PREFERENCE);
    return {
      providerId: PROVIDER_IDS.GEMINI_CASCADE,
      model: model.name,
      live: false,
      usable: text.map((m) => m.name),
    };
  }

  return null;
}

/**
 * The next usable model for the same key, after one model failed.
 * @param {Array} models full model list of the key
 * @param {string[]} tried model names that already failed
 */
export function detectNextProvider(models, tried = []) {
  const skip = new Set((tried || []).map((name) => String(name).replace(/^models\//, '')));
  const rest = (Array.isArray(models) ? models : []).filter((m) => m && m.name && !skip.has(m.name));
  return detectProvider(rest);
}

/** A short, unique name for a key the user did not name. */
export function autoKeyName(providerId, existingNames = []) {
  const base =
    providerId === PROVIDER_IDS.OPENAI_CASCADE
      ? 'OpenAI'
      : providerId === PROVIDER_IDS.GEMINI_CASCADE
        ? 'Gemini'
        : 'Gemini Live';
  const taken = new Set((existingNames || []).map((name) => String(name).trim().toLowerCase()));
  for (let i = 1; i <= 99; i += 1) {
    const name = `${base} ${i}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  return `${base} ${Date.now().toString(36)}`;
}
