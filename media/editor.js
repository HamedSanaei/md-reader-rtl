import editing from '../src/editing';

const { applyChange, minimalChange, normalizeSource, validEditorMessage } = editing;

export function createEditor({ host, content, t, notify }) {
  const pane = document.getElementById('editor-pane');
  const modes = document.querySelectorAll('[data-edit-mode]');
  let mode = 'reader';
  let session, revision, current = '', draft = '', inflight, saveIntent, freeze, visual, visualImport;
  let composing = false;
  let conflicting = false;
  let enabledPreview = false;
  let conflictRevision = 0;
  let dirty = false;
  let diskConflict = false;
  let counter = 0;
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
  const copy = button('editorCopyDraft', () => {
    host.postMessage({ type: 'editorCopyDraft', session, value: draft });
  });
  const reload = button('editorUseCurrent', () => {
    draft = current;
    conflicting = false;
    replaceSurface();
    updateLayout();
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
    raw.hidden = mode !== 'raw';
    visualPane.hidden = mode !== 'visual';
    if (session) content.hidden = editing && !enabledPreview;
    pane.parentElement.classList.toggle('editing-layout', editing);
    pane.parentElement.classList.toggle('editor-split', editing && enabledPreview);
    preview.setAttribute('aria-pressed', String(enabledPreview));
    save.disabled = !session || Boolean(freeze) || conflicting || diskConflict;
    if (saveAs) saveAs.disabled = !session || Boolean(freeze) || conflicting;
    reload.hidden = copy.hidden = !conflicting;
    note.textContent = t(conflicting ? 'editorStale' : diskConflict ? 'editorConflict' :
      (dirty || draft !== current) ? 'editorUnsaved' : 'editorReady');
    modes.forEach((control) => control.setAttribute('aria-pressed', String(control.dataset.editMode === mode)));
  }

  function replaceSurface() {
    if (raw.value !== draft) raw.value = draft;
    if (mode === 'visual') visual?.setSource(draft);
  }

  async function showVisual() {
    if (!visualImport) {
      visualImport = import('./visual-editor').then(({ createVisualEditor }) => {
        visual = createVisualEditor(visualPane, changed, t, () => {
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
      if (view) view.setSource(draft);
      else { mode = 'reader'; updateLayout(); }
    }
  }

  function changed(text) {
    draft = normalizeSource(text);
    updateLayout();
    flush();
  }

  function flush() {
    if (!session || inflight || composing || (mode === 'visual' && visual?.composing)) return;
    if (conflicting) {
      finishFreeze(false);
      return;
    }
    const change = minimalChange(current, draft);
    if (change) {
      const message = { type: 'editorEdit', session, revision, request: ++counter, change };
      if (!validEditorMessage(message)) {
        notify(t('editorUnavailable'));
        finishFreeze(false);
        return;
      }
      inflight = { request: message.request, expected: applyChange(current, change) };
      host.postMessage(message);
    } else if (freeze) {
      finishFreeze(true);
    } else if (saveIntent) {
      host.postMessage({ type: saveIntent, session, revision });
      saveIntent = null;
    }
  }

  function finishFreeze(ok) {
    if (!freeze || freeze.done) return;
    freeze.done = true;
    host.postMessage({ type: 'editorFlushed', token: freeze.token, ok });
  }

  function saveWhenReady(intent) {
    if (!session || freeze || conflicting) return;
    saveIntent = intent;
    flush();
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
        if (draft !== current) conflicting = true;
        saveIntent = null;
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
      if (!state.accepted || inflight.expected !== current || conflictRevision > revision) {
        conflicting = draft !== current;
      }
      inflight = null;
    } else if (current !== previous) {
      if (inflight || draft !== previous || composing || visual?.composing) {
        conflicting = true;
        conflictRevision = revision;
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
    if (conflicting) saveIntent = null;
    updateLayout();
    flush();
  }

  function reset() {
    session = revision = inflight = saveIntent = freeze = null;
    dirty = diskConflict = conflicting = enabledPreview = composing = false;
    conflictRevision = 0;
    mode = 'reader';
    current = draft = '';
    raw.value = '';
    visual?.setSource('');
    updateLayout();
  }

  function canSwitch() {
    return !freeze && !composing && !visual?.composing;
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
  return { receive, reset, canSwitch, hostAction, updateLabels, showPreview, previewUpdated: updateLayout };
}
