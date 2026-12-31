'use strict';
const { APPEARANCES, MODES } = require('./policy');
const { languages } = require('./i18n');

const MIN_FONT = 12;
const MAX_FONT = 32;
const FONT_SIZE = 17;
const WIDTH = 940;
const presets = Object.freeze({
  vazirmatn: '',
  dastkhat: 'Dastkhat',
  kalameh: 'Kalameh, KalamehWeb',
  iranyekan: 'IRANYekan, IRANYekanX, "IRAN Yekan"',
  system: 'system-ui',
  custom: '',
});

function number(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

// Permit installed font names and generic fallbacks, excluding CSS functions and escapes.
function fontStack(value) {
  if (typeof value !== 'string' || value.length > 250) return '';
  const names = value.split(',').map((name) => name.trim());
  const validName = /^[\p{L}\p{M}\p{N} _.-]+$/u;
  return names.map((name) => {
    const quoted = /^(['"])(.+)\1$/.exec(name);
    const plain = quoted ? quoted[2] : name;
    if (!validName.test(plain)) return null;
    return quoted || plain.includes(' ') ? `"${plain}"` : plain;
  }).reduce((stack, name) => stack === null || name === null ? null : [...stack, name], [])?.join(', ') || '';
}

const defaults = Object.freeze({
  appearance: 'auto', fontSize: FONT_SIZE, fontFamily: '', codeFontFamily: '', lineHeight: 1.85,
  documentWidth: WIDTH, widthMode: 'legacy', widthPercent: 80, fontPreset: 'legacy',
  language: 'auto', fileNavigation: 'linked', openByDefault: true, checkForUpdates: true,
});

const validators = {
  appearance: (value) => APPEARANCES.includes(value),
  fontSize: (value) => Number.isFinite(value) && value >= MIN_FONT && value <= MAX_FONT,
  fontFamily: (value) => value === '' || Boolean(fontStack(value)),
  codeFontFamily: (value) => value === '' || Boolean(fontStack(value)),
  lineHeight: (value) => Number.isFinite(value) && value >= 1.2 && value <= 2.8,
  documentWidth: (value) => Number.isFinite(value) && value >= 360 && value <= 1800,
  widthMode: (value) => ['legacy', 'default', 'fixed', 'full', 'percentage'].includes(value),
  widthPercent: (value) => Number.isFinite(value) && value >= 10 && value <= 100,
  fontPreset: (value) => typeof value === 'string' && (value === 'legacy' || Object.hasOwn(presets, value)),
  language: (value) => typeof value === 'string' && (value === 'auto' || Object.hasOwn(languages, value)),
  fileNavigation: (value) => ['linked', 'folder'].includes(value),
  openByDefault: (value) => typeof value === 'boolean',
  checkForUpdates: (value) => typeof value === 'boolean',
};

function validPreference(key, value) {
  return Object.hasOwn(validators, key) && validators[key](value);
}

function readerSettings(config, savedMode, savedSize) {
  const preferences = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (validPreference(key, config[key])) preferences[key] = config[key];
  }
  const documentWidth = number(config.documentWidth, WIDTH, 360, 1800);
  const legacyFamily = fontStack(config.fontFamily);
  const widthMode = preferences.widthMode === 'legacy' ?
    (documentWidth === WIDTH ? 'default' : 'fixed') : preferences.widthMode;
  const fontPreset = preferences.fontPreset === 'legacy' ?
    (legacyFamily ? 'custom' : 'vazirmatn') : preferences.fontPreset;
  const fontFamily = fontPreset === 'custom' ? legacyFamily : presets[fontPreset];
  const widthCss = widthMode === 'percentage' ? `${preferences.widthPercent}%` :
    widthMode === 'full' ? '100%' : `${widthMode === 'fixed' ? documentWidth : WIDTH}px`;
  return {
    ...preferences,
    mode: MODES.includes(savedMode) ? savedMode : 'auto',
    fontSize: number(config.fontSize ?? savedSize, FONT_SIZE, MIN_FONT, MAX_FONT),
    customFontFamily: legacyFamily,
    fontPreset,
    fontFamily,
    codeFontFamily: fontStack(config.codeFontFamily),
    lineHeight: number(config.lineHeight, 1.85, 1.2, 2.8),
    documentWidth,
    widthMode,
    widthCss,
  };
}

function typography(settings, print = false) {
  // Local fonts are usable for reading. Export uses only fonts cleared for embedding.
  const props = {
    '--fs': `${settings.fontSize}px`,
    '--line-height': settings.lineHeight,
    '--document-width': print ? '' : settings.widthCss,
    '--prose-font': print ? (settings.fontPreset === 'dastkhat' ? 'Dastkhat, Vazirmatn' : '') : settings.fontFamily,
    '--code-font': print ? '' : settings.codeFontFamily,
  };
  return Object.entries(props).filter(([, value]) => value !== '' && value !== undefined).map(([key, value]) => `${key}:${value}`).join(';');
}

module.exports = { typography, readerSettings, validPreference, defaults, FONT_SIZE, MIN_FONT, MAX_FONT };
