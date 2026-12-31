import editing from '../src/editing';
import visualHistoryModule from '../src/visual-history';

const {
  applyChange, buildRecoveryPayload, MAX_VISUAL_LENGTH, MAX_VISUAL_RECOVERY,
  minimalChange, normalizeSource, validEditorMessage,
} = editing;
const { createVisualHistory } = visualHistoryModule;

function mergeEditMeta(prev, next) {
  if (!next || next.source !== 'visual') return { source: 'nonVisual' };
  if (!prev) return { ...next };
  if (prev.source !== 'visual') return { source: 'nonVisual' };
  if (prev.activationId !== next.activationId || !prev.groupable || !next.groupable ||
      next.breakBefore || prev.breakAfter) {
    return {
      source: 'visual',
      activationId: next.activationId,
      groupable: false,
      breakBefore: true,
      breakAfter: Boolean(next.breakAfter || !next.groupable),
      undoHint: prev.undoHint,
      redoHint: next.redoHint,
    };
  }
  return {
    source: 'visual',
    activationId: next.activationId,
    groupable: true,
    breakBefore: Boolean(prev.breakBefore),
    breakAfter: false,
    undoHint: prev.undoHint,
    redoHint: next.redoHint,
  };
}

export function createEditor({ host, content, t, notify, openSource }) {
  const pane = document.getElementById('editor-pane');
  const modes = document.querySelectorAll('[data-edit-mode]');
  let mode = 'reader';
  let session, revision, current = '', draft = '', inflight, saveIntent, freeze, visual, visualImport;
  let composing = false;
  let conflicting = false;
  let enabledPreview = false;
  let dirty = false;
  let diskConflict = false;
  let counter = 0;
  let sequence = 0;
  let draftRevision = null;
  let attempt = null;
  let attemptRevision = null;
  let attemptReason = 'unrepresentable';
  let limitReached = false;
  let pendingSourceFallback = false;
  let copyPending = null;
  let replyTimer;
  let deliveryPending = false;
  let receivedSequence = 0;
  let draftReceiptState = 'idle';
  const visualHistory = createVisualHistory();
  let pendingEditMeta = null;
  let pendingHistoryOp = null;
  let visualHistoryAvailability = { canUndo: false, canRedo: false };
  let publishedHistoryState = null;
  let historyPublishTimer;
  const labels = [];
  const paragraph = (className) => {
    const element = document.createElement('p');
    element.className = className;
    return element;
  };
  const toolbar = document.createElement('div');
  toolbar.className = 'editor-actions';
  function button(key, action) {
    const control = document.createElement('button');
    control.type = 'button';
    control.addEventListener('click', action);
    toolbar.append(control);
    labels.push([control, key]);
    return control;
  }
  const save = button('editorSave', () => saveWhenReady('editorSave'));
  const saveAs = host.isDesktop ? button('editorSaveAs', () => saveWhenReady('editorSaveAs')) : null;
  const preview = button('editorPreview', () => {
    enabledPreview = !enabledPreview;
    updateLayout();
  });
  const copy = button('editorCopyDraft', copyDraft);
  const fallback = button('editorOpenSource', openSourceFallback);
  const retrySync = button('editorRetrySync', syncNow);
  const reload = button('editorUseCurrent', () => {
    loadCurrent();
  });
  const note = paragraph('editor-status');
  note.setAttribute('role', 'status');
  const recoveryStatus = paragraph('editor-status');
  recoveryStatus.id = 'editor-recovery-status';
  recoveryStatus.setAttribute('role', 'status');
  recoveryStatus.hidden = true;
  const raw = document.createElement('textarea');
  raw.id = 'markdown-source';
  raw.dir = 'auto';
  raw.spellcheck = false;
  raw.addEventListener('compositionstart', () => { composing = true; });
  raw.addEventListener('compositionend', () => {
    composing = false;
    changed(raw.value);
  });
  raw.addEventListener('input', () => {
    if (!composing) changed(raw.value);
  });
  const visualPane = document.createElement('div');
  visualPane.id = 'markdown-visual';
  pane.append(toolbar, note, recoveryStatus, raw, visualPane);

  function send(message) {
    try {
      host.postMessage(message);
      return true;
    } catch {
      notify(t('editorDeliveryFailed'));
      return false;
    }
  }

  function syncNow() {
    if (!session || (!inflight && !saveIntent?.request)) return;
    clearTimeout(replyTimer);
    const ok = send({
      type: 'editorSync',
      session,
      editRequest: inflight?.request,
      saveRequest: saveIntent?.request,
    });
    deliveryPending = true;
    updateLayout();
    notify(t(ok ? 'editorPending' : 'editorDeliveryFailed'));
  }

  function expectReply() {
    clearTimeout(replyTimer);
    if (!inflight && !saveIntent?.request) {
      deliveryPending = false;
      return;
    }
    replyTimer = setTimeout(() => {
      if (!session || (!inflight && !saveIntent?.request)) return;
      syncNow();
    }, 5000);
  }

  function recoveryRevision() {
    return attempt ? (attemptRevision ?? draftRevision ?? revision) : (draftRevision ?? revision);
  }

  function recoveryPayload() {
    return buildRecoveryPayload({ session, revision: recoveryRevision(), markdown: draft, attempt });
  }

  function canRecoverAttempt(attemptObj) {
    try {
      const encoded = JSON.stringify(attemptObj);
      if (encoded.length > MAX_VISUAL_RECOVERY) return null;
      const full = buildRecoveryPayload({
        session,
        revision: attemptRevision ?? draftRevision ?? revision,
        markdown: draft,
        attempt: attemptObj,
      });
      if (full.length > MAX_VISUAL_RECOVERY) return null;
      return encoded;
    } catch {
      return null;
    }
  }

  function copyDraft() {
    if (!session) return;
    const value = recoveryPayload();
    const request = ++counter;
    const message = { type: 'editorCopyDraft', session, request, value };
    if (!validEditorMessage(message)) {
      notify(t('editorCopyFailed'));
      return;
    }
    copyPending = { request };
    if (!send(message)) {
      copyPending = null;
      notify(t('editorCopyFailed'));
    }
  }

  function copyResult(data) {
    if (data.session !== session || !copyPending || data.request !== copyPending.request) return;
    copyPending = null;
    notify(t(data.ok ? 'editorCopied' : 'editorCopyFailed'));
  }

  function openSourceFallback() {
    if (inflight) {
      notify(t('editorPending'));
      return;
    }
    // Opening Source never discards recovery snapshots or overwrites newer native Source.
    if (host.isDesktop) {
      mode = 'raw';
      replaceSurface();
      raw.focus();
      updateLayout();
      openSource();
    } else {
      openSource();
    }
  }

  function loadCurrent() {
    if (inflight) return;
    draft = current;
    draftRevision = revision ?? null;
    conflicting = false;
    attempt = null;
    attemptRevision = null;
    attemptReason = 'unrepresentable';
    limitReached = false;
    pendingSourceFallback = false;
    visualHistory.clear();
    pendingEditMeta = null;
    pendingHistoryOp = null;
    if (!host.isDesktop) {
      send({ type: 'editorDiscardDraft', session });
      draftReceiptState = 'idle';
    }
    replaceSurface(true);
    updateLayout();
  }

  function updateLabels() {
    for (const [element, key] of labels) element.textContent = t(key);
    raw.setAttribute('aria-label', t('editorRaw'));
    pane.setAttribute('aria-label', t('editorMode'));
    visual?.updateLabels();
    updateLayout();
  }

  function publishHistoryState(immediate = false) {
    if (host.isDesktop) return;
    const active = mode === 'visual' && Boolean(session && visual);
    const next = active
      ? { active: true, canUndo: Boolean(visualHistoryAvailability.canUndo), canRedo: Boolean(visualHistoryAvailability.canRedo) }
      : { active: false, canUndo: false, canRedo: false };
    if (!publishedHistoryState && !next.active) return;
    if (publishedHistoryState &&
        publishedHistoryState.active === next.active &&
        publishedHistoryState.canUndo === next.canUndo &&
        publishedHistoryState.canRedo === next.canRedo) {
      clearTimeout(historyPublishTimer);
      historyPublishTimer = undefined;
      return;
    }
    const transientInflightDip = !immediate && active && publishedHistoryState?.active &&
      !next.canUndo && !next.canRedo &&
      (Boolean(inflight) || draft !== current) &&
      !conflicting && !attempt && !freeze && !composing && !visual?.composing && !deliveryPending;
    if (transientInflightDip) {
      if (historyPublishTimer === undefined) {
        historyPublishTimer = setTimeout(() => {
          historyPublishTimer = undefined;
          publishHistoryState(true);
        }, 120);
      }
      return;
    }
    clearTimeout(historyPublishTimer);
    historyPublishTimer = undefined;
    publishedHistoryState = next;
    send({ type: 'editorHistoryState', ...next });
  }

  function updateLayout() {
    const editingMode = mode !== 'reader';
    pane.hidden = !editingMode;
    pane.inert = Boolean(freeze);
    pane.dataset.recoveryState = draftReceiptState;
    pane.setAttribute('aria-busy', String(Boolean(inflight || saveIntent || composing || visual?.composing)));
    raw.hidden = mode !== 'raw';
    raw.readOnly = Boolean(attempt);
    visualPane.hidden = mode !== 'visual';
    if (session) content.hidden = editingMode && !enabledPreview;
    pane.parentElement.classList.toggle('editing-layout', editingMode);
    pane.parentElement.classList.toggle('editor-split', editingMode && enabledPreview);
    preview.setAttribute('aria-pressed', String(enabledPreview));
    save.disabled = !session || Boolean(freeze || saveIntent) || conflicting || Boolean(attempt) || diskConflict;
    if (saveAs) saveAs.disabled = !session || Boolean(freeze || saveIntent) || conflicting || Boolean(attempt);
    reload.hidden = !conflicting && !attempt;
    copy.hidden = reload.hidden && !deliveryPending && draftReceiptState !== 'failed' && !limitReached;
    retrySync.hidden = !deliveryPending;
    retrySync.disabled = !session || (!inflight && !saveIntent?.request);
    reload.disabled = Boolean(inflight);
    fallback.hidden = !attempt && !limitReached;
    fallback.disabled = Boolean(inflight);
    note.textContent = t(conflicting ? 'editorStale' : diskConflict ? 'editorConflict' :
      attempt ? (attemptReason === 'budget' ? 'editorVisualBudget' : 'editorUnrepresentable') :
      limitReached ? 'editorRecoveryLimit' :
      (dirty || draft !== current) ? 'editorUnsaved' : 'editorReady');
    const recoveryKey = {
      awaiting: 'editorRecoveryAwaiting',
      retained: 'editorRecoveryRetained',
      failed: 'editorRecoveryFailed',
    }[draftReceiptState];
    recoveryStatus.hidden = !recoveryKey;
    recoveryStatus.textContent = recoveryKey ? t(recoveryKey) : '';
    modes.forEach((control) => control.setAttribute('aria-pressed', String(control.dataset.editMode === mode)));
    visual?.refreshHistory();
    publishHistoryState();
  }

  function replaceSurface(force = false) {
    if (raw.value !== draft) raw.value = draft;
    if (visual && (mode === 'visual' || force)) {
      const ok = visual.setSource(draft, force);
      if (mode === 'visual' && !ok) requestSourceFallback();
    }
  }

  function sourceFallback() {
    pendingSourceFallback = false;
    if (host.isDesktop) {
      mode = 'raw';
      replaceSurface();
      raw.hidden = false;
      pane.hidden = false;
      raw.focus();
      openSource();
    } else {
      mode = 'reader';
      openSource();
    }
    notify(t('editorVisualBudget'));
    updateLayout();
  }

  function requestSourceFallback() {
    if (attempt || conflicting) {
      pendingSourceFallback = false;
      return;
    }
    notify(t('editorVisualBudget'));
    if (inflight || composing || visual?.composing) {
      pendingSourceFallback = true;
      updateLayout();
      return;
    }
    sourceFallback();
  }

  function canRunVisualHistory() {
    return Boolean(
      session && mode === 'visual' && !inflight && !composing && !visual?.composing &&
      !conflicting && !attempt && !freeze && !saveIntent && draft === current
    );
  }

  function requestVisualHistory(direction) {
    if (!canRunVisualHistory()) return false;
    const prepared = direction === 'undo'
      ? visualHistory.prepareUndo(current)
      : visualHistory.prepareRedo(current);
    if (!prepared || prepared.invalid) {
      updateLayout();
      return false;
    }
    if (!visual?.canApplySource(prepared.nextSource)) {
      visualHistory.clear();
      updateLayout();
      return false;
    }
    draft = prepared.nextSource;
    limitReached = false;
    pendingEditMeta = null;
    pendingHistoryOp = { direction, group: prepared.group, hint: prepared.hint };
    rememberDraft();
    updateLayout();
    flush();
    return true;
  }

  async function showVisual() {
    if (draft.length > MAX_VISUAL_LENGTH) return requestSourceFallback();
    if (!visualImport) {
      visualImport = import('./visual-editor').then(({ createVisualEditor }) => {
        visual = createVisualEditor(visualPane, {
          onChange: changed,
          onProblem: visualProblem,
          onLimit: visualLimit,
          onBudgetExceeded: requestSourceFallback,
          canRecover: canRecoverAttempt,
          onBreakGroup: () => visualHistory.breakGroup(),
          onUndo: () => requestVisualHistory('undo'),
          onRedo: () => requestVisualHistory('redo'),
          historyState: () => ({
            canUndo: canRunVisualHistory() && visualHistory.canUndo(),
            canRedo: canRunVisualHistory() && visualHistory.canRedo(),
          }),
          onHistoryState: (next) => {
            visualHistoryAvailability = { canUndo: Boolean(next?.canUndo), canRedo: Boolean(next?.canRedo) };
            publishHistoryState();
          },
          t,
          showPreview: () => {
            enabledPreview = true;
            updateLayout();
          },
        });
        return visual;
      }).catch(() => {
        visualImport = null;
        notify(t('editorUnavailable'));
        return null;
      });
    }
    const view = await visualImport;
    if (mode === 'visual') {
      if (!view) { mode = 'reader'; updateLayout(); }
      else if (!view.setSource(draft)) requestSourceFallback();
      else {
        view.refreshHistory();
        publishHistoryState(true);
      }
    }
  }

  function changed(text, meta = null) {
    draft = normalizeSource(text);
    limitReached = false;
    pendingHistoryOp = null;
    pendingEditMeta = mergeEditMeta(pendingEditMeta, meta);
    rememberDraft();
    updateLayout();
    flush();
  }

  function rememberDraft() {
    if (!session || host.isDesktop) return;
    const message = {
      type: 'editorDraft', session, revision: recoveryRevision(), sequence: ++sequence,
      value: draft, attempt: attempt ?? undefined,
    };
    if (!validEditorMessage(message)) {
      draftReceiptState = 'failed';
      notify(t('editorRecoveryFailed'));
      return;
    }
    if (send(message)) {
      draftReceiptState = 'awaiting';
    } else {
      draftReceiptState = 'failed';
    }
  }

  function visualProblem(problem, reason = 'unrepresentable') {
    const hadProblem = Boolean(attempt);
    attempt = problem;
    if (problem) {
      if (attemptRevision === null) attemptRevision = draftRevision ?? revision ?? null;
    } else {
      attemptRevision = null;
    }
    attemptReason = problem ? reason : 'unrepresentable';
    if (!problem) limitReached = false;
    if (!hadProblem && !problem) return;
    rememberDraft();
    if (problem && saveIntent && !saveIntent.request) cancelSave();
    updateLayout();
    if (problem) finishFreeze(false);
  }

  function visualLimit() {
    limitReached = true;
    updateLayout();
    notify(t('editorRecoveryLimit'));
  }

  function settled() {
    return !composing && !visual?.composing && !inflight && !conflicting && !attempt && draft === current;
  }

  function flush() {
    if (!session || inflight || composing || (mode === 'visual' && visual?.composing)) return;
    if (conflicting || attempt) {
      finishFreeze(false);
      return;
    }
    const change = minimalChange(current, draft);
    if (change) {
      const op = pendingHistoryOp
        ? { type: pendingHistoryOp.direction, group: pendingHistoryOp.group, hint: pendingHistoryOp.hint }
        : (mode === 'visual' && pendingEditMeta?.source === 'visual'
          ? { type: 'visualEdit', before: current, meta: pendingEditMeta }
          : { type: 'nonVisualEdit' });
      pendingHistoryOp = null;
      pendingEditMeta = null;
      const message = {
        type: 'editorEdit', session, revision, request: ++counter, change,
        ...(host.isDesktop ? {} : { sequence }),
      };
      if (!validEditorMessage(message)) {
        if (op.type === 'undo' || op.type === 'redo') {
          draft = current;
          visualHistory.clear();
          updateLayout();
        }
        notify(t('editorUnavailable'));
        finishFreeze(false);
        return;
      }
      inflight = { request: message.request, expected: applyChange(current, change), op };
      if (send(message)) expectReply();
      else {
        inflight = null;
        conflicting = true;
        pendingSourceFallback = false;
        visualHistory.clear();
        cancelSave();
        finishFreeze(false);
        updateLayout();
      }
    } else if (freeze) {
      finishFreeze(true);
    } else if (saveIntent && !saveIntent.request) {
      saveIntent.request = ++counter;
      if (send({ type: saveIntent.type, session, revision, request: saveIntent.request })) expectReply();
      else {
        saveIntent = null;
        updateLayout();
      }
    }
  }

  function finishFreeze(ok) {
    if (!freeze || freeze.done) return;
    freeze.done = true;
    send({ type: 'editorFlushed', token: freeze.token, ok });
  }

  function saveWhenReady(intent) {
    if (!session || freeze || saveIntent || conflicting || attempt || (diskConflict && intent === 'editorSave')) return;
    saveIntent = { type: intent };
    updateLayout();
    flush();
  }

  function cancelSave() {
    if (!saveIntent || saveIntent.request) return;
    saveIntent = null;
    expectReply();
    notify(t('editorSaveStale'));
  }

  function saveResult(data) {
    if (data.session !== session || !saveIntent || saveIntent.request !== data.request) return;
    saveIntent = null;
    expectReply();
    const message = { saved: 'editorSaved', failed: 'editorSaveFailed', stale: 'editorSaveStale', exists: 'editorSaveExists' }[data.result];
    if (message) notify(t(message));
    updateLayout();
  }

  function syncStatus(data) {
    if (data.session !== session) return;
    if (data.state === 'pending') {
      const matchesEdit = data.editRequest && inflight?.request === data.editRequest;
      const matchesSave = data.saveRequest && saveIntent?.request === data.saveRequest;
      if (!matchesEdit && !matchesSave) return;
      deliveryPending = true;
      updateLayout();
      notify(t('editorPending'));
    } else if (data.state === 'stale') {
      clearTimeout(replyTimer);
      inflight = null;
      saveIntent = null;
      deliveryPending = false;
      pendingSourceFallback = false;
      conflicting = true;
      visualHistory.clear();
      pendingEditMeta = null;
      pendingHistoryOp = null;
      finishFreeze(false);
      updateLayout();
      notify(t('editorStale'));
    }
  }

  function draftReceipt(data) {
    if (data.session !== session || data.sequence <= receivedSequence) return;
    receivedSequence = data.sequence;
    if (receivedSequence === sequence) {
      draftReceiptState = data.retained ? 'retained' : 'idle';
      updateLayout();
    }
  }

  function showPreview() {
    if (mode === 'reader' || enabledPreview) return;
    enabledPreview = true;
    updateLayout();
  }

  function receive(state) {
    if (session && state.session !== session) return;
    if (!session && !state.mode) return;
    session = state.session;
    const own = inflight && state.request === inflight.request;
    if (state.revision < (revision ?? 0)) {
      if (own) {
        inflight = null;
        expectReply();
        if (attempt || draft !== current) {
          conflicting = true;
          visualHistory.clear();
        }
        pendingSourceFallback = false;
        cancelSave();
        updateLayout();
        flush();
      }
      return;
    }
    dirty = state.dirty;
    diskConflict = state.conflict;
    const previous = current;
    current = state.source;
    revision = state.revision;
    if (draftRevision === null && !attempt && !conflicting) draftRevision = revision;
    if (own) {
      const completed = inflight;
      inflight = null;
      if (!state.accepted || completed.expected !== current) {
        conflicting = Boolean(attempt) || draft !== current;
        visualHistory.clear();
        pendingEditMeta = null;
        pendingHistoryOp = null;
        if (conflicting) pendingSourceFallback = false;
      } else {
        conflicting = false;
        if (!attempt) draftRevision = revision;
        if (completed.op?.type === 'undo') {
          visualHistory.commitUndo(completed.op.group);
          visual?.applyHistorySource(current, completed.op.hint);
        } else if (completed.op?.type === 'redo') {
          visualHistory.commitRedo(completed.op.group);
          visual?.applyHistorySource(current, completed.op.hint);
        } else if (completed.op?.type === 'visualEdit') {
          visualHistory.record(completed.op.before, current, completed.op.meta);
        } else {
          visualHistory.clear();
        }
      }
      expectReply();
    } else if (current !== previous) {
      visualHistory.clear();
      pendingEditMeta = null;
      pendingHistoryOp = null;
      if (attempt || inflight || draft !== previous || composing || visual?.composing) {
        conflicting = true;
        pendingSourceFallback = false;
      } else {
        draft = current;
        draftRevision = revision;
        replaceSurface();
      }
    }
    if (state.mode && mode !== state.mode) {
      visualHistory.breakGroup();
      mode = state.mode;
      if (mode === 'visual') showVisual();
      if (mode === 'raw') { replaceSurface(); raw.hidden = false; pane.hidden = false; raw.focus(); }
    }
    if (conflicting) cancelSave();
    updateLayout();
    flush();
    if (pendingSourceFallback && settled()) sourceFallback();
  }

  function reset() {
    clearTimeout(replyTimer);
    session = revision = inflight = saveIntent = freeze = copyPending = null;
    dirty = diskConflict = conflicting = enabledPreview = composing = false;
    deliveryPending = false;
    limitReached = false;
    pendingSourceFallback = false;
    sequence = 0;
    receivedSequence = 0;
    draftReceiptState = 'idle';
    draftRevision = null;
    attempt = null;
    attemptRevision = null;
    attemptReason = 'unrepresentable';
    visualHistory.clear();
    pendingEditMeta = null;
    pendingHistoryOp = null;
    clearTimeout(historyPublishTimer);
    historyPublishTimer = undefined;
    visualHistoryAvailability = { canUndo: false, canRedo: false };
    mode = 'reader';
    current = draft = '';
    raw.value = '';
    raw.readOnly = false;
    visual?.setSource('');
    updateLayout();
    publishHistoryState(true);
  }

  function canSwitch({ exporting = false, editRevision, reader = false, source = false } = {}) {
    if (source) {
      const ok = !composing && !visual?.composing && !inflight && !freeze && !saveIntent;
      if (!ok) notify(t('editorPending'));
      return ok;
    }
    if (reader && diskConflict) {
      notify(t('editorConflict'));
      return false;
    }
    const ready = settled() && !freeze && !saveIntent &&
      (!exporting || !session || editRevision === revision);
    if (!ready) notify(t(exporting ? 'pdfChanged' : 'editorPending'));
    return ready;
  }

  function hostAction(data) {
    if (data.type === 'editorFlush') {
      freeze = { token: data.token, done: false };
      if (mode === 'raw' && !composing && !attempt && raw.value !== draft) changed(raw.value);
      updateLayout();
      flush();
    } else if (data.type === 'editorUnfreeze') {
      freeze = null;
      updateLayout();
    } else if (data.action === 'editorUndo' || data.action === 'editorRedo') {
      const active = document.activeElement;
      const inOtherEditable = active && !visualPane.contains(active) &&
        (Boolean(active.closest('dialog')) || active.matches('input, textarea, [contenteditable="true"], [contenteditable=""]'));
      const inVisual = mode === 'visual' && !inOtherEditable;
      if (inVisual && visual) {
        if (data.action === 'editorUndo') visual.undo();
        else visual.redo();
      } else {
        document.execCommand(data.action === 'editorUndo' ? 'undo' : 'redo');
      }
    } else {
      saveWhenReady(data.action);
    }
  }

  document.addEventListener('keydown', (event) => {
    if (session && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && !event.altKey) {
      if (event.shiftKey && !host.isDesktop) return;
      event.preventDefault();
      saveWhenReady(event.shiftKey ? 'editorSaveAs' : 'editorSave');
    }
  });
  updateLabels();
  return {
    receive, reset, canSwitch, hostAction, saveResult, syncStatus, copyResult,
    draftReceipt, updateLabels, showPreview, previewUpdated: updateLayout,
  };
}
