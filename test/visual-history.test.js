'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  MAX_VISUAL_HISTORY_BYTES,
  MAX_VISUAL_HISTORY_GROUPS,
  createVisualHistory,
} = require('../src/visual-history');

test('VisualHistory records cross-block patches, replays exact undo/redo, and clears redo on new edit', () => {
  let clock = 1000;
  const history = createVisualHistory({ now: () => clock });
  const initial = '---\ntitle: "نمونه"\n---\n\nبند اول کلید\u200cواژه\n\nSecond paragraph 🙂\n\n~~~mermaid\nflowchart TD\nA --> B\n~~~\n';
  const afterA = initial.replace('بند اول کلید\u200cواژه', 'بند اول ویرایش\u200cشده');
  const afterB = afterA.replace('Second paragraph 🙂', 'Second paragraph revised 🙂');

  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);

  assert.equal(history.record(initial, afterA, { activationId: 1, groupable: true, undoHint: { offset: 25 } }), true);
  clock += 100;
  // Switching to block B (activationId 2) creates a distinct group.
  assert.equal(history.record(afterA, afterB, { activationId: 2, groupable: true, undoHint: { offset: 52 } }), true);
  assert.equal(history.stats().undoGroups, 2);

  // Prepare does NOT mutate stacks until confirmed commit.
  const prepUndoB = history.prepareUndo(afterB);
  assert.equal(prepUndoB.ok, true);
  assert.equal(prepUndoB.nextSource, afterA);
  assert.equal(history.stats().undoGroups, 2);
  assert.equal(history.stats().redoGroups, 0);

  assert.equal(history.commitUndo(prepUndoB.group), true);
  assert.equal(history.stats().undoGroups, 1);
  assert.equal(history.stats().redoGroups, 1);

  const prepUndoA = history.prepareUndo(afterA);
  assert.equal(prepUndoA.ok, true);
  assert.equal(prepUndoA.nextSource, initial);
  assert.equal(history.commitUndo(prepUndoA.group), true);
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), true);

  // Redo A then Redo B
  const prepRedoA = history.prepareRedo(initial);
  assert.equal(prepRedoA.ok, true);
  assert.equal(prepRedoA.nextSource, afterA);
  assert.equal(history.commitRedo(prepRedoA.group), true);

  const prepRedoB = history.prepareRedo(afterA);
  assert.equal(prepRedoB.ok, true);
  assert.equal(prepRedoB.nextSource, afterB);
  assert.equal(history.commitRedo(prepRedoB.group), true);
  assert.equal(history.canRedo(), false);

  // Undo B, then record a new edit -> redo stack must be cleared.
  const undoAgain = history.prepareUndo(afterB);
  history.commitUndo(undoAgain.group);
  assert.equal(history.canRedo(), true);
  const branched = afterA.replace('Second paragraph 🙂', 'Different branch');
  history.record(afterA, branched, { activationId: 3, groupable: false });
  assert.equal(history.canRedo(), false);
  assert.equal(history.prepareUndo(branched).nextSource, afterA);
});

test('VisualHistory groups consecutive typing and breaks on delay, block switch, formatting, paste, IME, or undo', () => {
  let clock = 5000;
  const history = createVisualHistory({ now: () => clock, groupDelayMs: 1000 });

  // Consecutive typing in same block merges into one group.
  history.record('a', 'ab', { activationId: 1, groupable: true });
  clock += 200;
  history.record('ab', 'abc', { activationId: 1, groupable: true });
  clock += 200;
  history.record('abc', 'abcd', { activationId: 1, groupable: true });
  assert.equal(history.stats().undoGroups, 1);

  // Pausing beyond groupDelayMs starts a new group.
  clock += 1500;
  history.record('abcd', 'abcde', { activationId: 1, groupable: true });
  assert.equal(history.stats().undoGroups, 2);

  // Formatting (groupable: false) starts its own sealed group so following typing starts another group.
  clock += 50;
  history.record('abcde', '**abcde**', { activationId: 1, groupable: false, breakBefore: true, breakAfter: true });
  clock += 50;
  history.record('**abcde**', '**abcde**!', { activationId: 1, groupable: true });
  assert.equal(history.stats().undoGroups, 4);

  // Explicit breakGroup() splits typing.
  history.breakGroup();
  clock += 50;
  history.record('**abcde**!', '**abcde**!!', { activationId: 1, groupable: true });
  assert.equal(history.stats().undoGroups, 5);

  // Undo walks each group cleanly in reverse.
  let cur = '**abcde**!!';
  for (const expected of ['**abcde**!', '**abcde**', 'abcde', 'abcd', 'a']) {
    const step = history.prepareUndo(cur);
    assert.equal(step.ok, true);
    assert.equal(step.nextSource, expected);
    history.commitUndo(step.group);
    cur = expected;
  }
  assert.equal(history.canUndo(), false);
});

test('VisualHistory invalidates incompatible history instead of replaying against externally changed text', () => {
  const history = createVisualHistory();
  history.record('Hello world', 'Hello Persian', { activationId: 1, groupable: false });

  // External edit changed text (even same length!) -> prepareUndo invalidates & clears.
  const mismatch = history.prepareUndo('Hallo Persian');
  assert.deepEqual(mismatch, { invalid: true });
  assert.equal(history.canUndo(), false);
  assert.equal(history.canRedo(), false);
  assert.equal(history.stats().bytes, 0);

  // Also test redo invalidation when source diverges after undo.
  history.record('One', 'Two', { activationId: 1, groupable: false });
  const prep = history.prepareUndo('Two');
  history.commitUndo(prep.group);
  const badRedo = history.prepareRedo('Xne');
  assert.deepEqual(badRedo, { invalid: true });
  assert.equal(history.canRedo(), false);
});

test('VisualHistory enforces both the 100-group limit and 1 MiB combined patch text budget by evicting oldest whole groups', () => {
  assert.equal(MAX_VISUAL_HISTORY_GROUPS, 100);
  assert.equal(MAX_VISUAL_HISTORY_BYTES, 1024 * 1024);

  // 1. 100-group cap
  const groupHistory = createVisualHistory();
  let text = 'seed-0';
  for (let i = 1; i <= 125; i++) {
    const next = `seed-${i}`;
    groupHistory.record(text, next, { activationId: i, groupable: false });
    text = next;
  }
  assert.equal(groupHistory.stats().undoGroups, MAX_VISUAL_HISTORY_GROUPS);
  // Undo all 100 retained groups -> lands cleanly at seed-25.
  for (let i = 124; i >= 25; i--) {
    const step = groupHistory.prepareUndo(text);
    assert.equal(step.ok, true);
    assert.equal(step.nextSource, `seed-${i}`);
    groupHistory.commitUndo(step.group);
    text = step.nextSource;
  }
  assert.equal(groupHistory.canUndo(), false);

  // 2. 1 MiB combined patch text byte cap (default budget)
  const byteHistory = createVisualHistory();
  let current = 'start';
  // Each full replacement of 100 Ki UTF-16 chars costs ~400 KiB (forward + inverse in UTF-16 bytes).
  for (let i = 1; i <= 6; i++) {
    const next = String(i).repeat(100 * 1024);
    byteHistory.record(current, next, { activationId: i, groupable: false });
    current = next;
    assert.ok(byteHistory.stats().bytes <= MAX_VISUAL_HISTORY_BYTES, `bytes ${byteHistory.stats().bytes} exceeded 1 MiB`);
  }
  assert.ok(byteHistory.stats().undoGroups >= 1 && byteHistory.stats().undoGroups < 6);
  // Remaining retained groups replay cleanly with zero corruption.
  while (byteHistory.canUndo()) {
    const step = byteHistory.prepareUndo(current);
    assert.equal(step.ok, true);
    byteHistory.commitUndo(step.group);
    current = step.nextSource;
  }
  assert.equal(byteHistory.stats().bytes <= MAX_VISUAL_HISTORY_BYTES, true);

  // 3. Separate instances share no global state.
  const docA = createVisualHistory();
  const docB = createVisualHistory();
  docA.record('A1', 'A2', { activationId: 1, groupable: false });
  assert.equal(docA.canUndo(), true);
  assert.equal(docB.canUndo(), false);
});
