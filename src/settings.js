'use strict';
const { APPEARANCES, MODES } = require('./policy');

const MIN_FONT = 12;
const MAX_FONT = 32;
const FONT_SIZE = 17;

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

function readerSettings(config, savedMode, savedSize) {
  return {
    mode: MODES.includes(savedMode) ? savedMode : 'auto',
    appearance: APPEARANCES.includes(config.appearance) ? config.appearance : 'auto',
    fontSize: number(config.fontSize ?? savedSize, FONT_SIZE, MIN_FONT, MAX_FONT),
    fontFamily: fontStack(config.fontFamily),
    codeFontFamily: fontStack(config.codeFontFamily),
    lineHeight: number(config.lineHeight, 1.85, 1.2, 2.8),
    documentWidth: number(config.documentWidth, 940, 360, 1800),
  };
}

function typography(settings) {
  const props = {
    '--fs': `${settings.fontSize}px`,
    '--line-height': settings.lineHeight,
    '--document-width': `${settings.documentWidth}px`,
    '--prose-font': settings.fontFamily,
    '--code-font': settings.codeFontFamily,
  };
  return Object.entries(props).filter(([, value]) => value !== '').map(([key, value]) => `${key}:${value}`).join(';');
}

module.exports = { typography, readerSettings, FONT_SIZE, MIN_FONT, MAX_FONT };
