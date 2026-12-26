/**
 * Prompt builders shared by the providers. One place for wording, so a change
 * to the instructions does not drift between adapters.
 */
import { languageLabel } from '../core/languages.js';

export function targetLanguageName(settings) {
  return languageLabel(settings.session.targetLang, 'en');
}

export function sourceLanguageName(settings) {
  return settings.session.sourceLang === 'auto'
    ? 'the speaker language detected automatically'
    : languageLabel(settings.session.sourceLang, 'en');
}

export function glossaryClause(settings) {
  const text = (settings.session.systemInstruction || '').trim();
  if (!text) return '';
  return `Glossary and style notes: ${text.slice(0, 2000)}`;
}

/** System instruction for the Live Translate model. */
export function liveTranslateInstruction(settings) {
  return [
    'You are a live dubbing engine.',
    `Translate speech into ${targetLanguageName(settings)} faithfully and concisely.`,
    'Keep names, numbers and units unchanged.',
    'Never add commentary and never skip a sentence.',
    glossaryClause(settings),
  ]
    .filter(Boolean)
    .join(' ');
}

/** System instruction for a conversational Live model used as an interpreter. */
export function interpreterInstruction(settings) {
  return [
    `You are a simultaneous interpreter. Input language: ${sourceLanguageName(settings)}.`,
    `Output language: ${targetLanguageName(settings)}.`,
    'Rules: translate everything you hear immediately into the output language.',
    'Speak only the translation. Do not answer questions, do not greet, do not comment.',
    'If the audio is music, noise or silence, output nothing.',
    'Keep names, numbers and units unchanged. Keep the speaker tone.',
    glossaryClause(settings),
  ]
    .filter(Boolean)
    .join(' ');
}

/** System instruction for the REST cascade: JSON with source and target text. */
export function cascadeInstruction(settings) {
  return [
    'You are a transcription and translation engine.',
    `Input language: ${sourceLanguageName(settings)}.`,
    `Output language: ${targetLanguageName(settings)}.`,
    'Return JSON only, with this exact shape: {"source":"...","target":"..."}.',
    'source is the verbatim transcript of the audio, target is its translation.',
    'If the audio has no speech, return empty strings.',
    glossaryClause(settings),
  ]
    .filter(Boolean)
    .join(' ');
}

export function isSameLanguage(sourceLang, targetLang) {
  if (!sourceLang || sourceLang === 'auto') return false;
  return sourceLang === targetLang;
}
