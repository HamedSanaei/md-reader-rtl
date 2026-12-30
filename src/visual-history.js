'use strict';

const { applicableChange, applyChange, minimalChange } = require('./editing');

const MAX_VISUAL_HISTORY_GROUPS = 100;
const MAX_VISUAL_HISTORY_BYTES = 1024 * 1024;
const VISUAL_HISTORY_GROUP_DELAY_MS = 1000;

function textHash(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${h1 >>> 0}:${h2 >>> 0}`;
}

function stepByteSize(forward, inverse) {
  return (forward.text.length + inverse.text.length) * 2;
}

function cloneHint(hint, fallbackOffset, opaque = false) {
  if (hint && typeof hint === 'object') {
    const result = {
      offset: Number.isSafeInteger(hint.offset) && hint.offset >= 0 ? hint.offset : fallbackOffset,
      opaque: Boolean(hint.opaque),
      append: Boolean(hint.append),
    };
    if (Number.isSafeInteger(hint.from) && hint.from >= 0 && Number.isSafeInteger(hint.to) && hint.to >= 0) {
      result.from = hint.from;
      result.to = hint.to;
    }
    return result;
  }
  return { offset: fallbackOffset, opaque: Boolean(opaque), append: false };
}

function createVisualHistory({
  maxGroups = MAX_VISUAL_HISTORY_GROUPS,
  maxBytes = MAX_VISUAL_HISTORY_BYTES,
  groupDelayMs = VISUAL_HISTORY_GROUP_DELAY_MS,
  now = () => Date.now(),
} = {}) {
  const undoStack = [];
  const redoStack = [];
  let totalBytes = 0;
  let sealed = true;

  function dropRedo() {
    while (redoStack.length) {
      totalBytes -= redoStack.pop().bytes;
    }
  }

  function evict(stack) {
    while (stack.length > maxGroups) {
      totalBytes -= stack.shift().bytes;
    }
    while (totalBytes > maxBytes && stack.length) {
      totalBytes -= stack.shift().bytes;
    }
    if (totalBytes < 0) totalBytes = 0;
  }

  function clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    totalBytes = 0;
    sealed = true;
  }

  function breakGroup() {
    sealed = true;
  }

  function record(before, after, meta = {}) {
    if (typeof before !== 'string' || typeof after !== 'string' || before === after) return false;
    const forward = minimalChange(before, after);
    if (!forward) return false;
    const removed = before.slice(forward.start, forward.end);
    const inverse = {
      start: forward.start,
      end: forward.start + forward.text.length,
      text: removed,
    };
    const bytes = stepByteSize(forward, inverse);
    const beforeHash = textHash(before);
    const afterHash = textHash(after);
    const timestamp = now();
    const step = { forward, inverse, bytes };

    dropRedo();

    if (bytes > maxBytes) {
      clear();
      return false;
    }

    const top = undoStack.at(-1);
    const canMerge = !sealed &&
      top &&
      top.groupable &&
      Boolean(meta.groupable) &&
      !meta.breakBefore &&
      top.activationId !== undefined &&
      top.activationId === meta.activationId &&
      timestamp - top.timestamp <= groupDelayMs &&
      top.afterLength === before.length &&
      top.afterHash === beforeHash &&
      top.bytes + bytes <= maxBytes;

    if (canMerge) {
      top.steps.push(step);
      top.bytes += bytes;
      top.afterLength = after.length;
      top.afterHash = afterHash;
      top.timestamp = timestamp;
      top.redoHint = cloneHint(meta.redoHint, forward.start + forward.text.length, meta.opaque);
      totalBytes += bytes;
    } else {
      const group = {
        steps: [step],
        bytes,
        beforeLength: before.length,
        beforeHash,
        afterLength: after.length,
        afterHash,
        activationId: meta.activationId,
        groupable: Boolean(meta.groupable && !meta.breakAfter),
        timestamp,
        undoHint: cloneHint(meta.undoHint, forward.start, meta.opaque),
        redoHint: cloneHint(meta.redoHint, forward.start + forward.text.length, meta.opaque),
      };
      undoStack.push(group);
      totalBytes += bytes;
    }

    evict(undoStack);
    sealed = Boolean(!meta.groupable || meta.breakAfter);
    return true;
  }

  function prepareUndo(currentSource) {
    if (!undoStack.length || typeof currentSource !== 'string') return null;
    const group = undoStack.at(-1);
    if (currentSource.length !== group.afterLength || textHash(currentSource) !== group.afterHash) {
      clear();
      return { invalid: true };
    }
    let candidate = currentSource;
    for (let i = group.steps.length - 1; i >= 0; i--) {
      const { forward, inverse } = group.steps[i];
      if (!applicableChange(candidate, inverse) || candidate.slice(inverse.start, inverse.end) !== forward.text) {
        clear();
        return { invalid: true };
      }
      candidate = applyChange(candidate, inverse);
    }
    if (candidate.length !== group.beforeLength || textHash(candidate) !== group.beforeHash) {
      clear();
      return { invalid: true };
    }
    return { ok: true, group, nextSource: candidate, hint: group.undoHint };
  }

  function commitUndo(group) {
    if (!undoStack.length || undoStack.at(-1) !== group) return false;
    undoStack.pop();
    redoStack.push(group);
    evict(redoStack);
    sealed = true;
    return true;
  }

  function prepareRedo(currentSource) {
    if (!redoStack.length || typeof currentSource !== 'string') return null;
    const group = redoStack.at(-1);
    if (currentSource.length !== group.beforeLength || textHash(currentSource) !== group.beforeHash) {
      clear();
      return { invalid: true };
    }
    let candidate = currentSource;
    for (let i = 0; i < group.steps.length; i++) {
      const { forward, inverse } = group.steps[i];
      if (!applicableChange(candidate, forward) || candidate.slice(forward.start, forward.end) !== inverse.text) {
        clear();
        return { invalid: true };
      }
      candidate = applyChange(candidate, forward);
    }
    if (candidate.length !== group.afterLength || textHash(candidate) !== group.afterHash) {
      clear();
      return { invalid: true };
    }
    return { ok: true, group, nextSource: candidate, hint: group.redoHint };
  }

  function commitRedo(group) {
    if (!redoStack.length || redoStack.at(-1) !== group) return false;
    redoStack.pop();
    undoStack.push(group);
    evict(undoStack);
    sealed = true;
    return true;
  }

  return {
    record,
    breakGroup,
    clear,
    canUndo: () => undoStack.length > 0,
    canRedo: () => redoStack.length > 0,
    prepareUndo,
    commitUndo,
    prepareRedo,
    commitRedo,
    stats: () => ({ undoGroups: undoStack.length, redoGroups: redoStack.length, bytes: totalBytes }),
  };
}

module.exports = {
  MAX_VISUAL_HISTORY_BYTES,
  MAX_VISUAL_HISTORY_GROUPS,
  VISUAL_HISTORY_GROUP_DELAY_MS,
  createVisualHistory,
  textHash,
};
