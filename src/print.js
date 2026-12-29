'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { typography } = require('./settings');
const { isDiagramImage } = require('./diagram-policy');

function escapeAttribute(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function printPage({ html, dir, settings, title, css, katexCss, scriptNonce, diagrams, csp, autoPrint = true }) {
  const images = new Map();
  let size = 0;
  for (const diagram of diagrams) {
    if (!diagram || !Number.isInteger(diagram.index) || diagram.index < 0 || diagram.index >= 500) continue;
    if (!isDiagramImage(diagram.payload)) continue;
    size += diagram.payload.length;
    if (size > 20_000_000) break;
    images.set(diagram.index, diagram.payload);
  }
  const ui = settings.ui;
  const missing = JSON.stringify(ui?.messages.unavailableImage || 'Image unavailable').replace(/</g, '\\u003c');
  let index = 0;
  const pageHtml = html.replace(/<figure class="diagram" dir="ltr">(<pre class="diagram-source">[\s\S]*?<\/pre>)<\/figure>/g, (original) => {
    const image = images.get(index++);
    return image ? `<figure class="diagram" dir="ltr"><img src="${escapeAttribute(image)}" alt="${escapeAttribute(ui?.messages.diagram || 'Mermaid diagram')}"></figure>` : original;
  });
  const policy = csp || `default-src 'none'; img-src file: data:; font-src file:; style-src file: 'unsafe-inline'; script-src 'nonce-${scriptNonce}'; base-uri 'none'; form-action 'none'; object-src 'none'`;
  const finish = autoPrint ? 'print()' : 'window.__mdReaderPrintReady=true';
  return `<!doctype html>
<html lang="${escapeAttribute(ui?.locale || 'en')}" dir="${ui?.dir === 'rtl' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${String(policy).replace(/[&<>"]/g, escapeAttribute)}">
<meta name="referrer" content="no-referrer">
<title>${escapeAttribute(title)}</title>
<link rel="stylesheet" href="${escapeAttribute(css)}">
<link rel="stylesheet" href="${escapeAttribute(katexCss)}">
</head><body data-appearance="light" style="${escapeAttribute(typography(settings, true))}">
<main id="content" dir="${dir === 'rtl' ? 'rtl' : 'ltr'}">${pageHtml}</main>
<script nonce="${scriptNonce}">addEventListener('load',async()=>{await document.fonts.ready;for(const image of document.images){if(!image.naturalWidth){const fallback=document.createElement('span');fallback.className='missing-image';fallback.textContent=${missing}+(image.alt?' · '+image.alt:'');image.replaceWith(fallback)}}${finish}})</script>
</body></html>`;
}

class PrintFiles {
  directory;

  constructor(mediaPath, katexPath) {
    this.mediaPath = mediaPath;
    this.katexPath = katexPath;
  }

  async create(output) {
    this.directory ??= fs.mkdtemp(path.join(os.tmpdir(), 'md-reader-rtl-'));
    const directory = await this.directory;
    const title = path.basename(output.title, path.extname(output.title)).replace(/[^\p{L}\p{N}_-]+/gu, '-') || 'document';
    const file = path.join(directory, `${title}-${crypto.randomBytes(6).toString('hex')}.html`);
    const html = printPage({
      ...output,
      css: pathToFileURL(path.join(this.mediaPath, 'viewer.css')).href,
      katexCss: pathToFileURL(this.katexPath).href,
      scriptNonce: crypto.randomBytes(16).toString('base64url'),
    });
    await fs.writeFile(file, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return file;
  }

  dispose() {
    this.directory?.then((directory) => fs.rm(directory, { recursive: true, force: true })).catch(() => {});
  }
}

module.exports = { printPage, PrintFiles };
