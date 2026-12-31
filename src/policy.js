'use strict';

const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const INVALID_URL = /[\u0000-\u001f\u007f\\]/;
const RASTER = /\.(?:avif|bmp|gif|ico|jpe?g|png|webp)$/i;
const MODES = ['auto', 'rtl', 'ltr'];
const APPEARANCES = ['auto', 'light', 'dark'];

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function splitLink(href) {
  const hash = href.indexOf('#');
  const address = hash < 0 ? href : href.slice(0, hash);
  const query = address.indexOf('?');
  return {
    file: decode(query < 0 ? address : address.slice(0, query)),
    fragment: hash < 0 ? '' : (decode(href.slice(hash + 1)) ?? ''),
  };
}

function classifyLink(href) {
  if (typeof href !== 'string' || href.length > 8192 || href.trim() !== href || INVALID_URL.test(href)) return null;
  if (SCHEME.test(href)) {
    if (/^https?:\/\//i.test(href)) {
      try {
        const url = new URL(href);
        return url.hostname && !url.username && !url.password ? 'external' : null;
      } catch {
        return null;
      }
    }
    if (/^mailto:[^/?#]+(?:\?[^#]*)?$/i.test(href) && !INVALID_URL.test(decode(href) ?? '\0')) return 'external';
    return null;
  }
  if (href.startsWith('#')) return decode(href.slice(1)) === null ? null : 'anchor';
  const { file } = splitLink(href);
  if (file === null || INVALID_URL.test(file) || file.includes(':') || file.startsWith('/')) return null;
  // Windows normalizes trailing dots and spaces in path components.
  if (file.split('/').some((part) => part !== '.' && part !== '..' && /[. ]$/.test(part))) return null;
  return file ? 'relative' : null;
}

function isRasterPath(href) {
  return classifyLink(href) === 'relative' && RASTER.test(splitLink(href).file);
}

function isMarkdown(file) {
  return typeof file === 'string' && /\.(?:md|markdown)$/i.test(file);
}

function validFileContext(message) {
  return typeof message.sessionId === 'string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(message.sessionId) &&
    Number.isSafeInteger(message.generation) && message.generation >= 0;
}

function validMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (['editorMode', 'editorEdit', 'editorSave', 'editorCopyDraft', 'editorDraft', 'editorDiscardDraft', 'editorRecover', 'editorSync', 'editorHistoryState'].includes(message.type)) {
    return require('./editing').validEditorMessage(message);
  }
  switch (message.type) {
    case 'ready':
    case 'editSource':
    case 'copied':
      return true;
    case 'fileTree':
      return ['linked', 'folder'].includes(message.mode) &&
        ['list', 'refresh', 'locate', 'expand', 'more', 'open', 'back', 'forward', 'hide'].includes(message.action) &&
        Number.isSafeInteger(message.request) && message.request > 0 &&
        (validFileContext(message) || (message.action === 'list' && message.sessionId === undefined && message.generation === undefined)) &&
        (message.id === undefined || (typeof message.id === 'string' && /^\d{1,16}$/.test(message.id)));
    case 'setPreferences':
      return message.value && typeof message.value === 'object' && !Array.isArray(message.value) &&
        Object.keys(message.value).length > 0 && Object.keys(message.value).length <= 8 &&
        Object.entries(message.value).every(([key, value]) => /^[a-zA-Z]{1,25}$/.test(key) &&
          (typeof value === 'boolean' || Number.isFinite(value) ||
            (typeof value === 'string' && value.length <= 250)));
    case 'setMode':
      return MODES.includes(message.value);
    case 'setAppearance':
      return APPEARANCES.includes(message.value);
    case 'setFontSize':
      return Number.isFinite(message.value) && Number.isInteger(message.value);
    case 'copyCode':
      return typeof message.value === 'string' && message.value.length <= 2_000_000;
    case 'link':
      return classifyLink(message.href) !== null;
    case 'print':
      return Number.isSafeInteger(message.revision) && Array.isArray(message.diagrams) && message.diagrams.length <= 500;
    default:
      return false;
  }
}

module.exports = { validFileContext, isMarkdown, classifyLink, isRasterPath, splitLink, validMessage, MODES, APPEARANCES };
