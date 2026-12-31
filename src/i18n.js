'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Keep locale metadata small. Read an individual offline catalog only when used.
const languages = Object.freeze({
  en: { name: 'English', dir: 'ltr' },
  fa: { name: 'فارسی', dir: 'rtl' },
  ar: { name: 'العربية', dir: 'rtl' },
  ur: { name: 'اردو', dir: 'rtl', preview: true },
  ps: { name: 'پښتو', dir: 'rtl', preview: true },
  ckb: { name: 'کوردیی سۆرانی', dir: 'rtl', preview: true },
  'sd-Arab': { name: 'سنڌي', dir: 'rtl', preview: true },
  'ug-Arab': { name: 'ئۇيغۇرچە', dir: 'rtl', preview: true },
  'ks-Arab': { name: 'کٲشُر', dir: 'rtl', preview: true },
  dv: { name: 'ދިވެހި', dir: 'rtl', preview: true },
});
const nativeMessageKeys = [
  'actionFailed', 'changed', 'copied', 'linkedMissing', 'printBrowser',
  'updateAvailable', 'updateAction', 'updateReleaseNotes', 'updateLater',
  'updateDisable', 'updateUpToDate', 'updateFailed',
];
const catalogs = new Map();
const interfaces = new Map();

function resolveLocale(value) {
  if (typeof value !== 'string' || value.length > 60) return 'en';
  try {
    const locale = new Intl.Locale(value.replaceAll('_', '-'));
    const script = `${locale.language}-${locale.script || locale.maximize().script}`;
    if (script && Object.hasOwn(languages, script)) return script;
    return Object.hasOwn(languages, locale.language) ? locale.language : 'en';
  } catch {
    return 'en';
  }
}

function catalog(locale) {
  if (!catalogs.has(locale)) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'locales', locale + '.json'), 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid message catalog');
      catalogs.set(locale, Object.freeze(data));
    } catch (error) {
      if (locale === 'en') throw error;
      catalogs.set(locale, {});
    }
  }
  return catalogs.get(locale);
}

function localization(preference, hostLocale) {
  const requested = resolveLocale(preference && preference !== 'auto' ? preference : hostLocale);
  if (!interfaces.has(requested)) {
    const translation = catalog(requested);
    const english = catalog('en');
    const required = Object.keys(english).filter((key) => !key.startsWith('editor') || key === 'editorTheme');
    const complete = required.every((key) => typeof translation[key] === 'string' && translation[key].trim());
    const locale = complete ? requested : 'en';
    const dir = languages[locale].dir;
    const messages = complete ? Object.freeze({ ...english, ...translation }) : english;
    const t = (key) => messages[key] ?? key;
    interfaces.set(requested, Object.freeze({ locale, dir, messages, t }));
  }
  return interfaces.get(requested);
}

function languagePayload(preference, hostLocale) {
  const { locale, dir, messages } = localization(preference, hostLocale);
  return { locale, dir, messages };
}

module.exports = { languages, nativeMessageKeys, resolveLocale, localization, languagePayload };
