(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const body = document.body;
  const content = document.getElementById('content');
  const fontValue = document.getElementById('fontValue');
  const fontDown = document.getElementById('fontDown');
  const fontUp = document.getElementById('fontUp');
  const appearance = document.getElementById('appearance');
  const print = document.getElementById('print');
  const status = document.getElementById('reader-status');
  const settings = { fontSize: 17, appearance: 'auto', fontFamily: '' };
  const post = (type, value) => vscode.postMessage({ type, value });
  const notify = (text) => { status.textContent = text; };
  const navigation = globalThis.MdReaderNavigation.createNavigation(content, vscode, notify);
  const diagrams = globalThis.MdReaderDiagrams;
  let renderRevision;

  function refreshDiagrams() {
    diagrams?.refresh(content, settings);
  }

  function applySettings(data) {
    const renderDiagram = settings.appearance !== data.appearance || settings.fontFamily !== data.fontFamily;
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

  window.addEventListener('message', ({ data }) => {
    if (!data) return;
    if (data.type === 'settings') {
      if (applySettings(data)) refreshDiagrams();
    } else if (data.type === 'render') {
      applySettings(data);
      renderRevision = data.revision;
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
    }
  });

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
  document.getElementById('edit').addEventListener('click', () => post('editSource'));

  print.addEventListener('click', async () => {
    print.disabled = true;
    const revision = renderRevision;
    try {
      const images = (await diagrams?.exportAll(content)) || [];
      if (revision !== renderRevision) {
        notify('The document changed while preparing PDF. Select Print again.');
        return;
      }
      vscode.postMessage({ type: 'print', diagrams: images, revision });
    } catch {
      if (revision === renderRevision) vscode.postMessage({ type: 'print', diagrams: [], revision });
    } finally {
      print.disabled = false;
    }
  });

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
    holder.querySelectorAll('button, .diagram-feedback, .diagram-export').forEach((element) => element.remove());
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
