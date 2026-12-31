'use strict';

const MAX_EDIT_LENGTH = 8_000_000;
const MAX_VISUAL_LENGTH = 128 * 1024;
const MAX_VISUAL_RECOVERY = MAX_VISUAL_LENGTH * 4;
const MAX_VISUAL_BLOCKS = 512;
const MAX_VISUAL_LINES = 8192;
const MAX_BLOCK_LENGTH = 32 * 1024;
const MAX_BLOCK_TOKENS = 4096;
const EDIT_MODES = ['reader', 'raw', 'visual'];

function buildRecoveryPayload({ session, revision, markdown = '', attempt } = {}) {
  if (attempt === undefined || attempt === null) return String(markdown);
  let attemptedBlock = attempt;
  if (typeof attempt === 'string') {
    try { attemptedBlock = JSON.parse(attempt); } catch { attemptedBlock = attempt; }
  }
  const payload = {};
  if (session) payload.session = session;
  if (Number.isSafeInteger(revision)) payload.revision = revision;
  payload.markdown = String(markdown);
  payload.attemptedBlock = attemptedBlock;
  return JSON.stringify(payload, null, 2);
}

function normalizeSource(text) {
  return text.replace(/\r\n?/g, '\n');
}

function validChange(change) {
  return change && Number.isSafeInteger(change.start) && Number.isSafeInteger(change.end) &&
    change.start >= 0 && change.end >= change.start && change.end <= MAX_EDIT_LENGTH &&
    typeof change.text === 'string' && change.text.length <= MAX_EDIT_LENGTH &&
    !/[\r\0]|[\uD800-\uDFFF]/u.test(change.text);
}

function isBoundary(text, offset) {
  const unit = text.charCodeAt(offset);
  return !(unit >= 0xdc00 && unit <= 0xdfff &&
    text.charCodeAt(offset - 1) >= 0xd800 && text.charCodeAt(offset - 1) <= 0xdbff);
}

function applicableChange(source, change) {
  return validChange(change) && change.end <= source.length &&
    source.length - (change.end - change.start) + change.text.length <= MAX_EDIT_LENGTH &&
    isBoundary(source, change.start) && isBoundary(source, change.end);
}

function minimalChange(source, next) {
  if (source === next) return null;
  let start = 0;
  while (start < source.length && start < next.length && source[start] === next[start]) start++;
  if (!isBoundary(source, start) || !isBoundary(next, start)) start--;
  let end = source.length;
  let nextEnd = next.length;
  while (end > start && nextEnd > start && source[end - 1] === next[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  if (!isBoundary(source, end) || !isBoundary(next, nextEnd)) {
    end++;
    nextEnd++;
  }
  return { start, end, text: next.slice(start, nextEnd) };
}

function applyChange(source, { start, end, text }) {
  return source.slice(0, start) + text + source.slice(end);
}

// Map textarea line endings back to disk offsets without changing untouched lines.
function physicalOffset(source, logicalOffset) {
  let physical = 0;
  for (let logical = 0; logical < logicalOffset; logical++, physical++) {
    if (source[physical] === '\r' && source[physical + 1] === '\n') physical++;
  }
  return physical;
}

function validEditorMessage(message) {
  const validSession = () => typeof message.session === 'string' && /^[0-9a-f-]{36}$/.test(message.session);
  const versioned = () => validSession() && Number.isSafeInteger(message.revision) && message.revision >= 0;
  const positive = (value) => Number.isSafeInteger(value) && value > 0;
  switch (message.type) {
    case 'editorMode': return EDIT_MODES.includes(message.value);
    case 'editorEdit': return versioned() && positive(message.request) &&
      (message.sequence === undefined || positive(message.sequence)) && validChange(message.change);
    case 'editorSave': return versioned() && positive(message.request);
    case 'editorCopyDraft': return validSession() &&
      (message.request === undefined || positive(message.request)) &&
      typeof message.value === 'string' && message.value.length <= MAX_EDIT_LENGTH;
    case 'editorDraft': return versioned() && positive(message.sequence) && typeof message.value === 'string' &&
      message.value.length <= MAX_VISUAL_LENGTH &&
      (message.attempt === undefined || typeof message.attempt === 'string' && message.attempt.length <= MAX_VISUAL_RECOVERY);
    case 'editorDiscardDraft': return validSession();
    case 'editorSync': return validSession() &&
      (message.editRequest === undefined || positive(message.editRequest)) &&
      (message.saveRequest === undefined || positive(message.saveRequest));
    case 'editorRecover': return validSession() && ['copy', 'open', 'discard'].includes(message.action);
    case 'editorHistoryState': return typeof message.active === 'boolean' &&
      typeof message.canUndo === 'boolean' && typeof message.canRedo === 'boolean';
    default: return false;
  }
}

module.exports = {
  MAX_EDIT_LENGTH, MAX_VISUAL_LENGTH, MAX_VISUAL_RECOVERY, MAX_VISUAL_BLOCKS, MAX_VISUAL_LINES,
  MAX_BLOCK_LENGTH, MAX_BLOCK_TOKENS, applicableChange, applyChange, buildRecoveryPayload,
  minimalChange, normalizeSource, physicalOffset, validEditorMessage,
};
