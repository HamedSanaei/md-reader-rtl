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
  const outlineToggle = document.getElementById('outline-toggle');
  const searchToggle = document.getElementById('search-toggle');
  const status = document.getElementById('reader-status');
  const settings = { fontSize: 17, appearance: 'auto', fontFamily: '' };
  const post = (type, value) => vscode.postMessage({ type, value });
  const notify = (text) => { status.textContent = text; };
  const navigation = globalThis.MdReaderNavigation.createNavigation(content, vscode, notify);
  const diagrams = globalThis.MdReaderDiagrams;
  let renderRevision;

  function setDocumentControlsEnabled(enabled) {
    for (const control of [copyButton, print, savePdf, editButton, outlineToggle, searchToggle]) {
      if (control) control.disabled = !enabled;
    }
  }

  function refreshDiagrams() {
    diagrams?.refresh(content, settings);
  }

  function applySettings(data) {
    const previousSystemDark = body.classList.contains('system-dark');
    if (data.systemTheme === 'dark' || data.systemTheme === 'light') {
      body.classList.toggle('system-dark', data.systemTheme === 'dark');
    }
    const systemChanged = previousSystemDark !== body.classList.contains('system-dark');
    const renderDiagram = settings.appearance !== data.appearance || settings.fontFamily !== data.fontFamily || systemChanged;
    Object.assign(settings, {
      appearance: data.appearance,
      fontFamily: data.fontFamily,
      fontSize: data.fontSize,
    });
    const size = Number.isFinite(data.fontSize) ? data.fontSize : 17;
    const width = Number.isFinite(data.documentWidth) ? data.documentWidth + 'px' : '';
    const styles = [
      ['--fs', size + 'px'],
      ['--line-height', Number.isFinite(data.lineHeight) ? String(data.lineHeight) : ''],
      ['--document-width', width],
      ['--prose-font', data.fontFamily],
      ['--code-font', data.codeFontFamily],
    ];
    for (const [property, value] of styles) body.style.setProperty(property, value || '');
    body.dataset.appearance = data.appearance || 'auto';
    appearance.value = body.dataset.appearance;
    fontValue.textContent = String(size);
    fontDown.disabled = size <= 12;
    fontUp.disabled = size >= 32;
    document.querySelectorAll('button[data-mode]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.mode === data.mode));
    });
    return renderDiagram;
  }

  function missingImage(image) {
    const fallback = document.createElement('span');
    const label = 'Image unavailable' + (image.alt ? ': ' + image.alt : '');
    fallback.className = 'missing-image';
    fallback.textContent = label;
    fallback.setAttribute('role', 'img');
    fallback.setAttribute('aria-label', label);
    image.replaceWith(fallback);
  }

  function handleMessage(data) {
    if (!data) return;
    if (data.type === 'settings') {
      if (applySettings(data)) refreshDiagrams();
    } else if (data.type === 'empty') {
      applySettings(data);
      renderRevision = undefined;
      content.innerHTML = '';
      content.hidden = true;
      if (emptyState) emptyState.hidden = false;
      setDocumentControlsEnabled(false);
      navigation.refresh([]);
    } else if (data.type === 'render') {
      applySettings(data);
      renderRevision = data.revision;
      content.hidden = false;
      if (emptyState) emptyState.hidden = true;
      setDocumentControlsEnabled(true);
      content.dir = data.dir;
      content.innerHTML = data.html;
      for (const image of content.querySelectorAll('img.document-image')) {
        if (image.complete && image.naturalWidth === 0) missingImage(image);
      }
      navigation.refresh(data.headings || []);
      refreshDiagrams();
      if (typeof data.anchor === 'string') navigation.jumpTo(data.anchor);
    } else if (data.type === 'anchor' && typeof data.anchor === 'string') {
      navigation.jumpTo(data.anchor);
    } else if (data.type === 'status' && typeof data.value === 'string') {
      notify(data.value);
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
  editButton.addEventListener('click', () => post('editSource'));
  openFile?.addEventListener('click', () => post('openFile'));
  emptyOpen?.addEventListener('click', () => post('openFile'));

  async function requestDocumentExport(type, button) {
    if (renderRevision === undefined) return;
    button.disabled = true;
    const revision = renderRevision;
    try {
      const images = (await diagrams?.exportAll(content)) || [];
      if (revision !== renderRevision) {
        notify('The document changed while preparing PDF. Select Print again.');
        return;
      }
      vscode.postMessage({ type, diagrams: images, revision });
    } catch {
      if (revision === renderRevision) vscode.postMessage({ type, diagrams: [], revision });
    } finally {
      button.disabled = renderRevision === undefined;
    }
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
      vscode.postMessage({ type: 'link', href });
      return;
    }
    let anchor;
    try {
      anchor = decodeURIComponent(href.slice(1));
    } catch {
      notify('Invalid heading or reference link.');
      return;
    }
    navigation.jumpTo(anchor, true);
  });

  post('ready');
})();
