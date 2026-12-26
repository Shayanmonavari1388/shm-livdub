/**
 * Language table. `code` is a BCP-47 language code, which is what the Gemini
 * Live API translationConfig.targetLanguageCode expects.
 */

export const LANGUAGES = [
  { code: 'fa', en: 'Persian', fa: 'فارسی', native: 'فارسی', rtl: true },
  { code: 'en', en: 'English', fa: 'انگلیسی', native: 'English' },
  { code: 'tr', en: 'Turkish', fa: 'ترکی استانبولی', native: 'Türkçe' },
  { code: 'ar', en: 'Arabic', fa: 'عربی', native: 'العربية', rtl: true },
  { code: 'fr', en: 'French', fa: 'فرانسوی', native: 'Français' },
  { code: 'de', en: 'German', fa: 'آلمانی', native: 'Deutsch' },
  { code: 'es', en: 'Spanish', fa: 'اسپانیایی', native: 'Español' },
  { code: 'ru', en: 'Russian', fa: 'روسی', native: 'Русский' },
  { code: 'ja', en: 'Japanese', fa: 'ژاپنی', native: '日本語' },
  { code: 'zh', en: 'Chinese (Mandarin)', fa: 'چینی', native: '中文' },
  { code: 'hi', en: 'Hindi', fa: 'هندی', native: 'हिन्दी' },
  { code: 'ur', en: 'Urdu', fa: 'اردو', native: 'اردو', rtl: true },
  { code: 'it', en: 'Italian', fa: 'ایتالیایی', native: 'Italiano' },
  { code: 'pt', en: 'Portuguese', fa: 'پرتغالی', native: 'Português' },
  { code: 'nl', en: 'Dutch', fa: 'هلندی', native: 'Nederlands' },
  { code: 'pl', en: 'Polish', fa: 'لهستانی', native: 'Polski' },
  { code: 'ko', en: 'Korean', fa: 'کره‌ای', native: '한국어' },
  { code: 'id', en: 'Indonesian', fa: 'اندونزیایی', native: 'Bahasa Indonesia' },
  { code: 'uk', en: 'Ukrainian', fa: 'اوکراینی', native: 'Українська' },
  { code: 'sv', en: 'Swedish', fa: 'سوئدی', native: 'Svenska' },
  { code: 'he', en: 'Hebrew', fa: 'عبری', native: 'עברית', rtl: true },
  { code: 'th', en: 'Thai', fa: 'تایلندی', native: 'ไทย' },
  { code: 'vi', en: 'Vietnamese', fa: 'ویتنامی', native: 'Tiếng Việt' },
  { code: 'ms', en: 'Malay', fa: 'مالایی', native: 'Bahasa Melayu' },
  { code: 'ro', en: 'Romanian', fa: 'رومانیایی', native: 'Română' },
  { code: 'el', en: 'Greek', fa: 'یونانی', native: 'Ελληνικά' },
  { code: 'cs', en: 'Czech', fa: 'چکی', native: 'Čeština' },
  { code: 'hu', en: 'Hungarian', fa: 'مجاری', native: 'Magyar' },
  { code: 'fi', en: 'Finnish', fa: 'فنلاندی', native: 'Suomi' },
  { code: 'da', en: 'Danish', fa: 'دانمارکی', native: 'Dansk' },
  { code: 'no', en: 'Norwegian', fa: 'نروژی', native: 'Norsk' },
  { code: 'sw', en: 'Swahili', fa: 'سواحیلی', native: 'Kiswahili' },
  { code: 'az', en: 'Azerbaijani', fa: 'آذربایجانی', native: 'Azərbaycanca' },
  { code: 'bn', en: 'Bengali', fa: 'بنگالی', native: 'বাংলা' },
  { code: 'tl', en: 'Filipino', fa: 'فیلیپینی', native: 'Filipino' },
  { code: 'ta', en: 'Tamil', fa: 'تامیلی', native: 'தமிழ்' },
  { code: 'sr', en: 'Serbian', fa: 'صربی', native: 'Српски' },
  { code: 'bg', en: 'Bulgarian', fa: 'بلغاری', native: 'Български' },
  { code: 'hr', en: 'Croatian', fa: 'کروات', native: 'Hrvatski' },
  { code: 'ca', en: 'Catalan', fa: 'کاتالان', native: 'Català' },
];

const BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));

export const SOURCE_LANGUAGES = [
  { code: 'auto', en: 'Auto detect', fa: 'تشخیص خودکار', native: 'Auto' },
  ...LANGUAGES,
];

export function isLanguageCode(code) {
  return BY_CODE.has(code);
}

export function languageLabel(code, uiLang = 'fa') {
  if (code === 'auto') return uiLang === 'fa' ? 'تشخیص خودکار' : 'Auto detect';
  const item = BY_CODE.get(code);
  if (!item) return code;
  if (uiLang === 'fa') return item.fa;
  return item.en;
}

export function isRtl(code) {
  const item = BY_CODE.get(code);
  return Boolean(item && item.rtl);
}
