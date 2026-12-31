(function () {
  'use strict';

  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : globalThis.MdReaderHost;
  const body = document.body;
  const content = document.getElementById('content');
  const emptyState = document.getElementById('empty-state');
  const openFile = document.getElementById('open-file');
  const emptyOpen = document.getElementById('empty-open');
  const fontValue = document.getElementById('fontValue');
  const fontDown = document.getElementById('fontDown');
  const fontUp = document.getElementById('fontUp');
  const appearance = document.getElementById('appearance');
  const copyButton = document.getElementById('copy');
  const print = document.getElementById('print');
  const savePdf = document.getElementById('save-pdf');
  const editButton = document.getElementById('edit');
  const visualButton = document.getElementById('visual-mode');
  const readerButton = document.getElementById('read-mode');
  const outlineToggle = document.getElementById('outline-toggle');
  const searchToggle = document.getElementById('search-toggle');
  const status = document.getElementById('reader-status');
  const zoomIndicator = document.getElementById('zoom-indicator');
  const recovery = document.getElementById('editor-recovery');
  const updateBanner = document.getElementById('update-banner');
  const updateMessage = document.getElementById('update-message');
  const updateHint = document.getElementById('update-hint');
  let editor;
  let recoveredSession;
  let activeUpdate = null;
  let appliedFontSize = null;
  let zoomTimer;
  const ZOOM_HIDE_DELAY_MS = 2500;
  const DEFAULT_FONT_SIZE = 17;
  const settings = { fontSize: 17, appearance: 'auto', fontFamily: '' };
  function sendNavigation(message) {
    const moves = message.type === 'openFile' || message.type === 'link' ||
      message.type === 'fileTree' && ['open', 'back', 'forward'].includes(message.action);
    if (!moves || !editor || editor.canSwitch()) vscode.postMessage(message);
  }
  const post = (type, value) => sendNavigation({ type, value });
  const openSource = () => {
    if (vscode.isDesktop) post('editorMode', 'raw');
    else post('editSource');
  };
  const notify = (text, visible = false) => {
    status.classList.toggle('screen-reader-only', !visible);
    status.textContent = text;
  };
  const preferenceDialog = document.getElementById('reader-settings');
  const preferences = Array.from(document.querySelectorAll('[data-preference]'));
  const previewStatus = document.getElementById('font-status');
  const staticLabels = Array.from(document.querySelectorAll('[data-text], [data-label], [data-title], [data-placeholder], [data-preview-name]'));
  let messages;
  let chosenFont;
  let fontPreviewRevision = 0;
  let fontAvailable;
  const t = (key, fallback = '') => messages?.[key] || fallback;
  const navigationHost = { ...vscode, postMessage: sendNavigation };
  const navigation = globalThis.MdReaderNavigation.createNavigation(content, navigationHost, notify, t);
  const files = globalThis.MdReaderNavigation.createFiles(navigationHost, t);
  const resets = {
    general: vscode.isDesktop ? { checkForUpdates: true } : { openByDefault: true, checkForUpdates: true },
    appearance: { appearance: 'auto' },
    typography: { fontPreset: 'vazirmatn', fontFamily: '', codeFontFamily: '', fontSize: 17, lineHeight: 1.85 },
    layout: { widthMode: 'default', widthPercent: 80 },
    language: { language: 'auto' },
    fileNavigation: { fileNavigation: 'linked' },
  };

  function translate(elements) {
    if (!messages) return;
    for (const element of elements) {
      const { text, label, title, placeholder, previewName } = element.dataset;
      if (previewName) element.textContent = previewName + ' (' + t('previewLanguage', 'Preview') + ')';
      if (text && t(text)) element.textContent = t(text);
      for (const [attr, key] of [['aria-label', label], ['title', title], ['placeholder', placeholder]]) {
        if (key && t(key)) element.setAttribute(attr, t(key));
      }
    }
  }

  function translateMissingImage(element) {
    const fallback = t('unavailableImage', 'Image unavailable');
    const label = fallback + (element.dataset.imageAlt ? ': ' + element.dataset.imageAlt : '');
    element.textContent = label;
    element.setAttribute('aria-label', label);
  }

  function translateDocument() {
    translate(content.querySelectorAll('[data-text], [data-label], [data-title]'));
    for (const image of content.querySelectorAll('[data-image-alt]')) translateMissingImage(image);
    for (const title of content.querySelectorAll('.admonition > .admonition-title > strong')) {
      const kind = Array.from(title.closest('.admonition').classList).find((name) => name.startsWith('admonition-'));
      title.textContent = t(kind?.slice(11), title.textContent);
    }
  }

  function updateLanguage(ui) {
    if (!ui || !ui.messages) return false;
    if (document.documentElement.lang === ui.locale && document.documentElement.dir === ui.dir) {
      messages ||= ui.messages;
      return false;
    }
    messages = ui.messages;
    document.documentElement.lang = ui.locale;
    document.documentElement.dir = ui.dir;
    translate(staticLabels);
    navigation.updateLanguage();
    files.updateLanguage();
    renderUpdateBanner();
    if (zoomIndicator && !zoomIndicator.hidden && appliedFontSize !== null) {
      zoomIndicator.textContent = formatZoomPercent(appliedFontSize);
    }
    return true;
  }

  function formatZoomPercent(size) {
    const percent = Math.round((size / DEFAULT_FONT_SIZE) * 100);
    return new Intl.NumberFormat(document.documentElement.lang || 'en', { style: 'percent' }).format(percent / 100);
  }

  function clearZoomIndicator() {
    clearTimeout(zoomTimer);
    zoomTimer = undefined;
    if (zoomIndicator) zoomIndicator.hidden = true;
  }

  function showZoomIndicator(size) {
    if (!zoomIndicator) return;
    clearTimeout(zoomTimer);
    zoomIndicator.textContent = formatZoomPercent(size);
    zoomIndicator.hidden = false;
    zoomTimer = setTimeout(() => {
      zoomTimer = undefined;
      zoomIndicator.hidden = true;
    }, ZOOM_HIDE_DELAY_MS);
  }

  function renderUpdateBanner() {
    if (!updateBanner || !updateMessage) return;
    if (!activeUpdate) {
      updateBanner.hidden = true;
      return;
    }
    const { currentVersion, latestVersion, packageKind, assetName } = activeUpdate;
    updateMessage.textContent = t('updateAvailable', 'Md Reader RTL {latest} is available (installed: {current}).')
      .replace('{latest}', latestVersion)
      .replace('{current}', currentVersion);
    if (updateHint) {
      let hint = '';
      if (packageKind === 'linux-deb' && assetName) {
        hint = t('updateLinuxDebHint', 'Download the .deb package and run: sudo apt install ./{file}').replace('{file}', assetName);
      } else if (packageKind === 'linux-pacman' && assetName) {
        hint = t('updateLinuxPacmanHint', 'Download the .pacman package and run: sudo pacman -U ./{file}').replace('{file}', assetName);
      }
      updateHint.textContent = hint;
      updateHint.hidden = !hint;
    }
    updateBanner.hidden = false;
  }

  function showFontStatus() {
    previewStatus.textContent = chosenFont === undefined ? '' :
      fontAvailable === false ? t('fontUnavailable') : t('installedHint');
  }

  function previewFont(data) {
    const names = ['kalameh', 'iranyekan', 'custom'].includes(data.fontPreset) ? data.fontFamily : undefined;
    if (names === chosenFont) return showFontStatus();
    chosenFont = names;
    fontAvailable = undefined;
    const revision = ++fontPreviewRevision;
    showFontStatus();
    if (names === undefined) return;
    // A local() probe checks availability without network access or system enumeration.
    const families = names.split(',').map((value) => value.trim().replace(/^"|"$/g, ''))
      .filter((value) => /^[\p{L}\p{M}\p{N} _.-]+$/u.test(value));
    const probes = families.map((value) => Promise.resolve().then(() =>
      new FontFace('MdReaderFontProbe', 'local("' + value + '")').load()));
    Promise.any(probes).then(() => true, () => false).then((available) => {
      if (revision !== fontPreviewRevision) return;
      fontAvailable = available;
      showFontStatus();
    });
  }

  function syncPreferences(data) {
    for (const control of preferences) {
      const key = control.dataset.preference;
      const value = key === 'fontFamily' ? data.customFontFamily : data[key];
      if (value !== undefined) {
        if (control.type === 'checkbox') control.checked = value;
        else if (control !== document.activeElement || control.type !== 'text') control.value = value;
      }
      if (key === 'widthPercent') control.closest('label').hidden = data.widthMode !== 'percentage';
      if (key === 'documentWidth') control.closest('label').hidden = data.widthMode !== 'fixed';
      if (key === 'fontFamily') control.closest('label').hidden = data.fontPreset !== 'custom';
    }
    if (preferenceDialog.open) previewFont(data);
  }

  const diagrams = globalThis.MdReaderDiagrams;
  let renderRevision;
  let renderedEditRevision;
  let editorImport;

  function setDocumentControlsEnabled(enabled) {
    for (const control of [copyButton, print, savePdf, editButton, readerButton, visualButton, outlineToggle, searchToggle, document.getElementById('files-toggle')]) {
      if (control) control.disabled = !enabled;
    }
  }

  function syncColorScheme() {
    const highContrastLight = body.classList.contains('vscode-high-contrast-light');
    const highContrastDark = body.classList.contains('vscode-high-contrast') && !highContrastLight;
    const appearanceMode = body.dataset.appearance || 'auto';
    const isDark = highContrastDark || (!highContrastLight && (
      appearanceMode === 'dark' ||
      (appearanceMode === 'auto' && (body.classList.contains('vscode-dark') || body.classList.contains('system-dark')))
    ));
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  }

  function refreshDiagrams() {
    syncColorScheme();
    diagrams?.refresh(content, settings);
  }

  function applySettings(data) {
    const languageChanged = updateLanguage(data.ui);
    if (languageChanged) translateDocument();
    syncPreferences(data);
    files.change(data.fileNavigation, data.fileContext, data.refreshFiles ? 'update' : undefined);
    const previousSystemDark = body.classList.contains('system-dark');
    if (data.systemTheme === 'dark' || data.systemTheme === 'light') {
      body.classList.toggle('system-dark', data.systemTheme === 'dark');
    }
    const systemChanged = previousSystemDark !== body.classList.contains('system-dark');
    const renderDiagram = settings.appearance !== data.appearance || settings.fontFamily !== data.fontFamily ||
      settings.fontPreset !== data.fontPreset || systemChanged || languageChanged;
    Object.assign(settings, {
      appearance: data.appearance,
      fontFamily: data.fontFamily,
      fontPreset: data.fontPreset,
      messages,
      fontSize: data.fontSize,
    });
    const size = Number.isFinite(data.fontSize) ? data.fontSize : DEFAULT_FONT_SIZE;
    const previousFontSize = appliedFontSize;
    appliedFontSize = size;
    if (previousFontSize !== null && previousFontSize !== size) {
      showZoomIndicator(size);
    }
    const width = /^\d+(?:\.\d+)?(?:px|%)$/.test(data.widthCss || '') ? data.widthCss :
      Number.isFinite(data.documentWidth) ? data.documentWidth + 'px' : '';
    const styles = [
      ['--fs', size + 'px'],
      ['--line-height', Number.isFinite(data.lineHeight) ? String(data.lineHeight) : ''],
      ['--document-width', width],
      ['--prose-font', data.fontFamily],
      ['--code-font', data.codeFontFamily],
    ];
    for (const [property, value] of styles) body.style.setProperty(property, value || '');
    body.dataset.appearance = data.appearance || 'auto';
    syncColorScheme();
    appearance.value = body.dataset.appearance;
    fontValue.textContent = new Intl.NumberFormat(document.documentElement.lang).format(size);
    fontDown.disabled = size <= 12;
    fontUp.disabled = size >= 32;
    document.querySelectorAll('button[data-mode]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.mode === data.mode));
    });
    editor?.updateLabels();
    return renderDiagram;
  }

  function missingImage(image) {
    const fallback = document.createElement('span');
    fallback.className = 'missing-image';
    fallback.dataset.imageAlt = image.alt;
    fallback.setAttribute('role', 'img');
    translateMissingImage(fallback);
    image.replaceWith(fallback);
  }

  function handleMessage(data) {
    if (!data) return;
    if (data.type === 'showSettings') {
      showSettings();
    } else if (data.type === 'fileTree') {
      files.apply(data);
    } else if (data.type === 'filesContext') {
      files.change(undefined, data.fileContext, data.refresh ? 'resync' : undefined);
    } else if (data.type === 'settings') {
      if (applySettings(data)) refreshDiagrams();
    } else if (data.type === 'empty') {
      editor?.reset();
      applySettings(data);
      renderRevision = undefined;
      renderedEditRevision = undefined;
      content.innerHTML = '';
      content.hidden = true;
      if (emptyState) emptyState.hidden = false;
      setDocumentControlsEnabled(false);
      navigation.refresh([]);
    } else if (data.type === 'render') {
      if (data.resetEditor) editor?.reset();
      applySettings(data);
      renderRevision = data.revision;
      renderedEditRevision = data.editRevision ?? data.revision;
      content.hidden = false;
      if (emptyState) emptyState.hidden = true;
      setDocumentControlsEnabled(true);
      if (visualButton) visualButton.disabled = !data.editorAvailable;
      content.dir = data.dir;
      content.innerHTML = data.html;
      translateDocument();
      for (const image of content.querySelectorAll('img.document-image')) {
        if (image.complete && image.naturalWidth === 0) missingImage(image);
      }
      navigation.refresh(data.headings || []);
      refreshDiagrams();
      if (typeof data.anchor === 'string') navigation.jumpTo(data.anchor);
      editor?.previewUpdated();
    } else if (data.type === 'editorState' && editorImport) {
      editorImport.then((active) => active?.receive(data));
    } else if (data.type === 'editorSaveResult') {
      editor?.saveResult(data);
    } else if (data.type === 'editorSyncStatus') {
      editor?.syncStatus(data);
    } else if (data.type === 'editorCopyResult') {
      editor?.copyResult(data);
    } else if (data.type === 'editorDraftReceipt') {
      editor?.draftReceipt(data);
    } else if (data.type === 'editorRecovery' && recovery) {
      recoveredSession = data.session;
      recovery.hidden = !recoveredSession;
    } else if (data.type === 'editorFlush' || data.type === 'editorUnfreeze' || data.type === 'editorIntent') {
      if (editor) editor.hostAction(data);
      else if (data.type === 'editorFlush') vscode.postMessage({ type: 'editorFlushed', token: data.token, ok: true });
    } else if (data.type === 'updateAvailable' && updateBanner) {
      activeUpdate = data;
      renderUpdateBanner();
    } else if (data.type === 'updateHidden' && updateBanner) {
      activeUpdate = null;
      renderUpdateBanner();
    } else if (data.type === 'anchor' && typeof data.anchor === 'string') {
      navigation.jumpTo(data.anchor);
    } else if (data.type === 'status' && typeof data.value === 'string') {
      notify(data.value, Boolean(data.visible));
    }
  }

  if (typeof vscode.onMessage === 'function') vscode.onMessage(handleMessage);
  else window.addEventListener('message', ({ data }) => handleMessage(data));

  new MutationObserver(refreshDiagrams).observe(body, { attributes: true, attributeFilter: ['class'] });
  content.addEventListener('error', (event) => {
    if (event.target.matches?.('img.document-image')) missingImage(event.target);
  }, true);

  document.querySelectorAll('button[data-mode]').forEach((button) => {
    button.addEventListener('click', () => post('setMode', button.dataset.mode));
  });
  fontDown.addEventListener('click', () => post('setFontSize', settings.fontSize - 1));
  fontUp.addEventListener('click', () => post('setFontSize', settings.fontSize + 1));
  appearance.addEventListener('change', () => post('setAppearance', appearance.value));
  if (!vscode.isDesktop) editButton.addEventListener('click', () => {
    if (!editor || editor.canSwitch({ source: true })) openSource();
  });
  for (const button of recovery?.querySelectorAll('[data-recover]') ?? []) {
    button.addEventListener('click', () => {
      if (recoveredSession) vscode.postMessage({ type: 'editorRecover', session: recoveredSession, action: button.dataset.recover });
    });
  }
  for (const button of updateBanner?.querySelectorAll('[data-update-action]') ?? []) {
    button.addEventListener('click', () => {
      if (!activeUpdate) return;
      vscode.postMessage({
        type: 'updateAction',
        action: button.dataset.updateAction,
        version: activeUpdate.latestVersion,
      });
    });
  }
  for (const button of document.querySelectorAll('[data-edit-mode]')) {
    button.addEventListener('click', async () => {
      const mode = button.dataset.editMode;
      if (mode === 'reader' && !editorImport) return;
      if (!editorImport) {
        editorImport = import(body.dataset.editorModule).then(({ createEditor }) => {
          editor = createEditor({ host: vscode, content, t, notify: (text) => notify(text, true), openSource });
          return editor;
        }).catch(() => {
          editorImport = null;
          notify(t('editorUnavailable'));
          return null;
        });
      }
      const active = await editorImport;
      if (active?.canSwitch({ reader: mode === 'reader' })) post('editorMode', mode);
    });
  }
  openFile?.addEventListener('click', () => post('openFile'));
  emptyOpen?.addEventListener('click', () => post('openFile'));

  async function requestDocumentExport(type, button) {
    if (renderRevision === undefined || editor && !editor.canSwitch({ exporting: true, editRevision: renderedEditRevision })) return;
    editor?.showPreview();
    button.disabled = true;
    const revision = renderRevision;
    try {
      let images = [];
      if (diagrams) images = await diagrams.exportAll(content).catch(() => []);
      if (images === null || revision !== renderRevision ||
          editor && !editor.canSwitch({ exporting: true, editRevision: renderedEditRevision })) {
        notify(t('pdfChanged', 'The document changed while preparing PDF. Select Print again.'), true);
        return;
      }
      vscode.postMessage({ type, diagrams: images, revision });
    } finally {
      button.disabled = renderRevision === undefined;
    }
  }

  function showSettings() {
    if (preferenceDialog.open) return;
    preferenceDialog.showModal();
    previewFont(settings);
  }

  document.getElementById('settings-open').addEventListener('click', showSettings);
  document.getElementById('settings-close').addEventListener('click', () => preferenceDialog.close());

  for (const control of preferences) {
    if (control.type === 'range' && control.dataset.preference === 'widthPercent') {
      control.addEventListener('input', () => {
        body.style.setProperty('--document-width', control.valueAsNumber + '%');
        preferenceDialog.querySelector('input[type="number"][data-preference="widthPercent"]').value = control.value;
      });
    }
    control.addEventListener('change', () => {
      if (!control.reportValidity()) return;
      const key = control.dataset.preference;
      const value = control.type === 'checkbox' ? control.checked : ['range', 'number'].includes(control.type) ?
        control.valueAsNumber : control.value;
      if (typeof value === 'number' && !Number.isFinite(value)) return;
      post('setPreferences', { [key]: value });
    });
  }
  for (const button of preferenceDialog.querySelectorAll('[data-reset]')) {
    button.addEventListener('click', () => post('setPreferences', resets[button.dataset.reset]));
  }

  print.addEventListener('click', () => requestDocumentExport('print', print));
  savePdf?.addEventListener('click', () => requestDocumentExport('savePdf', savePdf));

  if (typeof vscode.openDroppedFile === 'function') {
    window.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('drop', (event) => {
      event.preventDefault();
      const file = event.dataTransfer?.files?.[0];
      if (file) vscode.openDroppedFile(file);
    });
  }

  if (vscode.isDesktop) {
    document.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'o') {
        event.preventDefault();
        post('openFile');
      } else if (key === 'p' && event.shiftKey && savePdf && !savePdf.disabled) {
        event.preventDefault();
        requestDocumentExport('savePdf', savePdf);
      } else if (key === 'p' && !event.shiftKey && !print.disabled) {
        event.preventDefault();
        requestDocumentExport('print', print);
      } else if (key === '=' || key === '+') {
        event.preventDefault();
        post('setFontSize', settings.fontSize + 1);
      } else if (key === '-') {
        event.preventDefault();
        post('setFontSize', settings.fontSize - 1);
      } else if (key === '0') {
        event.preventDefault();
        post('setFontSize', 17);
      }
    });
  }

  function copyHtml(fragment, plain) {
    const copyStyle = "font-family:Tahoma,Arial,sans-serif;font-size:14px;color:#080808;";
    const onCopy = (event) => {
      if (!event.clipboardData) return;
      event.clipboardData.setData('text/html', '<div dir="' + content.dir + '" style="' + copyStyle + '">' + fragment + '</div>');
      event.clipboardData.setData('text/plain', plain);
      event.preventDefault();
    };
    document.addEventListener('copy', onCopy, { once: true });
    if (document.execCommand('copy')) post('copied');
    else document.removeEventListener('copy', onCopy);
  }

  document.getElementById('copy').addEventListener('click', () => {
    const selection = window.getSelection();
    const holder = document.createElement('div');
    let plain;
    if (selection?.rangeCount && content.contains(selection.anchorNode) && content.contains(selection.focusNode) &&
        selection.toString().trim()) {
      holder.append(selection.getRangeAt(0).cloneContents());
      plain = selection.toString();
    } else {
      holder.append(...Array.from(content.childNodes, (node) => node.cloneNode(true)));
    }
    holder.querySelectorAll('button, .diagram-feedback, .diagram-warning, .diagram-export').forEach((element) => element.remove());
    if (plain === undefined) {
      holder.className = 'copy-buffer';
      holder.setAttribute('aria-hidden', 'true');
      holder.inert = true;
      body.append(holder);
      plain = holder.innerText;
      holder.remove();
    }
    copyHtml(holder.innerHTML, plain);
  });

  content.addEventListener('click', (event) => {
    const copy = event.target.closest('button.copy-code');
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('pre code');
      if (code) post('copyCode', code.textContent);
      return;
    }
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href');
    if (!href.startsWith('#')) {
      sendNavigation({ type: 'link', href });
      return;
    }
    let anchor;
    try {
      anchor = decodeURIComponent(href.slice(1));
    } catch {
      notify(t('invalidHeading', 'Invalid heading or reference link.'));
      return;
    }
    navigation.jumpTo(anchor, true);
  });

  window.addEventListener('pagehide', clearZoomIndicator);
  post('ready');
})();
