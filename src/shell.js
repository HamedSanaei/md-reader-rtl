'use strict';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function shell({ css, katexCss, js, navigation, diagrams, nonce, csp, host = 'vscode' }) {
  const desktop = host === 'desktop';
  const script = (uri) => uri ? `<script type="module" nonce="${escape(nonce)}" src="${escape(uri)}"></script>` : '';
  const style = (uri) => uri ? `<link rel="stylesheet" href="${escape(uri)}">` : '';
  const openButton = desktop ? '    <button id="open-file" type="button" title="Open Markdown file (Ctrl+O)">Open</button>\n' : '';
  const savePdfButton = desktop ? '    <button id="save-pdf" type="button" title="Save as PDF (Ctrl+Shift+P)">Save PDF</button>\n' : '';
  const autoLabel = desktop ? 'System theme' : 'Editor theme';
  const emptyState = desktop ? `  <section id="empty-state" aria-label="No document open" hidden>
    <div class="empty-card">
      <h1>Md Reader RTL</h1>
      <p>Open a local <code>.md</code> or <code>.markdown</code> file, or drop one onto this window.</p>
      <p dir="rtl">یک فایل <code>.md</code> یا <code>.markdown</code> باز کنید یا آن را در این پنجره رها کنید.</p>
      <button id="empty-open" type="button">Open Markdown File…</button>
    </div>
  </section>\n` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escape(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Md Reader RTL</title>
${style(katexCss)}
${style(css)}
${script(navigation)}
${script(diagrams)}
${script(js)}
</head>
<body>
<header id="toolbar">
  <div class="toolbar-row">
${openButton}    <button id="outline-toggle" type="button" aria-expanded="false" aria-controls="outline">Outline</button>
    <button id="search-toggle" type="button" aria-expanded="false" aria-controls="reader-search">Find</button>
    <div class="group" role="group" aria-label="Text direction">
      <button type="button" data-mode="auto" aria-pressed="true" aria-label="Automatic text direction">Auto</button>
      <button type="button" data-mode="rtl" aria-pressed="false" aria-label="Right-to-left text direction">RTL</button>
      <button type="button" data-mode="ltr" aria-pressed="false" aria-label="Left-to-right text direction">LTR</button>
    </div>
    <div class="group font-controls" role="group" aria-label="Text size">
      <button id="fontDown" type="button" aria-label="Smaller text">A−</button>
      <output id="fontValue" aria-label="Text size">17</output>
      <button id="fontUp" type="button" aria-label="Larger text">A+</button>
    </div>
    <select id="appearance" aria-label="Appearance">
      <option value="auto">${autoLabel}</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
    <div class="spacer"></div>
    <button id="copy" type="button">Copy</button>
    <button id="print" type="button" title="Print or Save as PDF">Print</button>
${savePdfButton}    <button id="edit" type="button">Edit Source</button>
  </div>
  <form id="reader-search" role="search" aria-label="Find in document" hidden>
    <input id="search-input" type="search" aria-label="Find in document" placeholder="Find in document" autocomplete="off" dir="auto">
    <span id="search-count" role="status" aria-atomic="true"></span>
    <button id="search-prev" type="button" aria-label="Previous match" title="Previous match (Shift+Enter)">↑</button>
    <button id="search-next" type="button" aria-label="Next match" title="Next match (Enter)">↓</button>
    <button id="search-close" type="button" aria-label="Close search">×</button>
  </form>
</header>
<div id="reader-layout">
  <nav id="outline" aria-label="Document outline" hidden>
    <div class="outline-header">
      <strong>On this page</strong>
      <button id="outline-close" type="button" aria-label="Close outline">×</button>
    </div>
    <div id="outline-list"></div>
  </nav>
${emptyState}  <main id="content" aria-label="Markdown document" tabindex="-1"></main>
</div>
<p id="reader-status" class="screen-reader-only" role="status"></p>
</body>
</html>`;
}

module.exports = { shell };
