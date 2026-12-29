import editing from '../src/editing';

const { applyChange, MAX_VISUAL_LENGTH, minimalChange, normalizeSource, validEditorMessage } = editing;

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
  let attempt = null;
  let replyTimer;
  let deliveryPending = false;
  let receivedSequence = 0;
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
  const fallback = button('editorCopyAndSource', () => {
    copyDraft();
    loadCurrent();
    openSource();
  });
  const reload = button('editorUseCurrent', () => {
    loadCurrent();
  });
  const note = paragraph('editor-status');
  note.setAttribute('role', 'status');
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
  pane.append(toolbar, note, raw, visualPane);

  function send(message) {
    try {
      host.postMessage(message);
      return true;
    } catch {
      notify(t('editorDeliveryFailed'));
      return false;
    }
  }

  function expectReply() {
    clearTimeout(replyTimer);
    if (!inflight && !saveIntent?.request) return;
    replyTimer = setTimeout(() => {
      send({ type: 'editorSync', session, editRequest: inflight?.request, saveRequest: saveIntent?.request });
      deliveryPending = true;
      updateLayout();
      notify(t('editorPending'));
    }, 5000);
  }

  function copyDraft() {
    send({ type: 'editorCopyDraft', session, value: attempt ?? draft });
  }

  function loadCurrent() {
    if (inflight) return;
    draft = current;
    conflicting = false;
    attempt = null;
    if (!host.isDesktop) send({ type: 'editorDiscardDraft', session });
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

  function updateLayout() {
    const editing = mode !== 'reader';
    pane.hidden = !editing;
    pane.inert = Boolean(freeze);
    pane.setAttribute('aria-busy', String(Boolean(inflight || saveIntent || composing || visual?.composing)));
    raw.hidden = mode !== 'raw';
    visualPane.hidden = mode !== 'visual';
    if (session) content.hidden = editing && !enabledPreview;
    pane.parentElement.classList.toggle('editing-layout', editing);
    pane.parentElement.classList.toggle('editor-split', editing && enabledPreview);
    preview.setAttribute('aria-pressed', String(enabledPreview));
    save.disabled = !session || Boolean(freeze || saveIntent) || conflicting || Boolean(attempt) || diskConflict;
    if (saveAs) saveAs.disabled = !session || Boolean(freeze || saveIntent) || conflicting || Boolean(attempt);
    reload.hidden = !conflicting && !attempt;
    copy.hidden = reload.hidden && !deliveryPending;
    reload.disabled = fallback.disabled = Boolean(inflight);
    fallback.hidden = !attempt;
    note.textContent = t(conflicting ? 'editorStale' : diskConflict ? 'editorConflict' :
      attempt ? 'editorUnrepresentable' : (dirty || draft !== current) ? 'editorUnsaved' : 'editorReady');
    modes.forEach((control) => control.setAttribute('aria-pressed', String(control.dataset.editMode === mode)));
  }

  function replaceSurface(force = false) {
    if (raw.value !== draft) raw.value = draft;
    if (mode === 'visual' && visual && !visual.setSource(draft, force)) sourceFallback();
  }

  function sourceFallback() {
    mode = 'reader';
    openSource();
    notify(t('editorVisualBudget'));
    updateLayout();
  }

  async function showVisual() {
    if (draft.length > MAX_VISUAL_LENGTH) return sourceFallback();
    if (!visualImport) {
      visualImport = import('./visual-editor').then(({ createVisualEditor }) => {
        visual = createVisualEditor(visualPane, changed, visualProblem, t, () => {
          enabledPreview = true;
          updateLayout();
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
      else if (!view.setSource(draft)) sourceFallback();
    }
  }

  function changed(text) {
    draft = normalizeSource(text);
    rememberDraft();
    updateLayout();
    flush();
  }

  function rememberDraft() {
    if (!session || host.isDesktop) return;
    const message = { type: 'editorDraft', session, revision, sequence: ++sequence, value: draft, attempt: attempt ?? undefined };
    if (validEditorMessage(message)) send(message);
    else notify(t('editorDeliveryFailed'));
  }

  function visualProblem(problem) {
    const hadProblem = Boolean(attempt);
    attempt = problem;
    if (!hadProblem && !problem) return;
    rememberDraft();
    if (problem && saveIntent && !saveIntent.request) cancelSave();
    updateLayout();
    if (problem) finishFreeze(false);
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
      const message = {
        type: 'editorEdit', session, revision, request: ++counter, change,
        ...(host.isDesktop ? {} : { sequence }),
      };
      if (!validEditorMessage(message)) {
        notify(t('editorUnavailable'));
        finishFreeze(false);
        return;
      }
      inflight = { request: message.request, expected: applyChange(current, change) };
      if (send(message)) expectReply();
      else {
        inflight = null;
        conflicting = true;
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
    deliveryPending = false;
    expectReply();
    const message = { saved: 'editorSaved', failed: 'editorSaveFailed', stale: 'editorSaveStale', exists: 'editorSaveExists' }[data.result];
    if (message) notify(t(message));
    updateLayout();
  }

  function draftReceipt(data) {
    if (data.session !== session || data.sequence <= receivedSequence) return;
    receivedSequence = data.sequence;
    if (receivedSequence === sequence && deliveryPending) {
      deliveryPending = false;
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
        if (draft !== current) conflicting = true;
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
    if (own) {
      deliveryPending = false;
      if (!state.accepted || inflight.expected !== current) {
        conflicting = draft !== current;
      } else conflicting = false;
      inflight = null;
      expectReply();
    } else if (current !== previous) {
      if (inflight || draft !== previous || composing || visual?.composing) {
        conflicting = true;
      } else {
        draft = current;
        replaceSurface();
      }
    }
    if (state.mode && mode !== state.mode) {
      mode = state.mode;
      if (mode === 'visual') showVisual();
      if (mode === 'raw') { replaceSurface(); raw.hidden = false; pane.hidden = false; raw.focus(); }
    }
    if (conflicting) cancelSave();
    updateLayout();
    flush();
  }

  function reset() {
    clearTimeout(replyTimer);
    session = revision = inflight = saveIntent = freeze = null;
    dirty = diskConflict = conflicting = enabledPreview = composing = false;
    deliveryPending = false;
    sequence = 0;
    receivedSequence = 0;
    attempt = null;
    mode = 'reader';
    current = draft = '';
    raw.value = '';
    visual?.setSource('');
    updateLayout();
  }

  function canSwitch({ exporting = false, editRevision, reader = false } = {}) {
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
      if (mode === 'raw' && !composing && raw.value !== draft) changed(raw.value);
      updateLayout();
      flush();
    } else if (data.type === 'editorUnfreeze') {
      freeze = null;
      updateLayout();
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
  return { receive, reset, canSwitch, hostAction, saveResult, draftReceipt, updateLabels, showPreview, previewUpdated: updateLayout };
}
