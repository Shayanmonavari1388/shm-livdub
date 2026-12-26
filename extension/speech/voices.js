/**
 * Voice presets offered in the options page.
 * Empty voice = let the provider choose. Live Translate then copies the voice
 * of each speaker, so a man keeps a man's voice and a woman keeps hers.
 */
export const GEMINI_VOICES = [
  'Kore',
  'Puck',
  'Charon',
  'Fenrir',
  'Aoede',
  'Leda',
  'Orus',
  'Zephyr',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Callirrhoe',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat',
];

/** Gender of each Gemini voice, from the official voice table. */
export const GEMINI_VOICE_GENDER = {
  Achernar: 'female',
  Aoede: 'female',
  Autonoe: 'female',
  Callirrhoe: 'female',
  Despina: 'female',
  Erinome: 'female',
  Gacrux: 'female',
  Kore: 'female',
  Laomedeia: 'female',
  Leda: 'female',
  Pulcherrima: 'female',
  Sulafat: 'female',
  Vindemiatrix: 'female',
  Zephyr: 'female',
  Achird: 'male',
  Algenib: 'male',
  Algieba: 'male',
  Alnilam: 'male',
  Charon: 'male',
  Enceladus: 'male',
  Fenrir: 'male',
  Iapetus: 'male',
  Orus: 'male',
  Puck: 'male',
  Rasalgethi: 'male',
  Sadachbia: 'male',
  Sadaltager: 'male',
  Schedar: 'male',
  Umbriel: 'male',
  Zubenelgenubi: 'male',
};

export const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];

export function voiceOptionsFor(providerId) {
  if (providerId === 'openai-compatible-cascade') return OPENAI_VOICES;
  return GEMINI_VOICES;
}

/** Voices of one gender, in the listed order. */
export function voicesByGender(gender) {
  return GEMINI_VOICES.filter((voice) => GEMINI_VOICE_GENDER[voice] === gender);
}

/**
 * Everything the voice picker shows, as plain data.
 * `kept` is a value saved earlier that is not in the list any more; it stays
 * selectable so a provider change does not silently drop the user's choice.
 */
export function voicePickerModel(providerId, labels, kept = '') {
  const text = labels || {};
  const options = [{ value: '', label: text.auto || 'Automatic' }];
  const groups = [];
  if (providerId === 'openai-compatible-cascade') {
    for (const voice of OPENAI_VOICES) options.push({ value: voice, label: voice });
  } else {
    groups.push({
      label: text.female || 'Female',
      options: voicesByGender('female').map((voice) => ({ value: voice, label: voice })),
    });
    groups.push({
      label: text.male || 'Male',
      options: voicesByGender('male').map((voice) => ({ value: voice, label: voice })),
    });
  }
  const known = voiceOptionsFor(providerId);
  const extra =
    kept && !known.includes(kept)
      ? { value: kept, label: `${text.custom || 'Custom'}: ${kept}` }
      : null;
  return { options, groups, extra };
}
