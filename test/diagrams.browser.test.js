'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { DIAGRAM_IMAGE_PREFIX, diagramSourceError, isDiagramImage } = require('../src/diagram-policy');
const { render } = require('../src/render');

const bundle = path.join(__dirname, '..', 'dist');
const fixture = path.join(__dirname, 'fixtures', 'diagrams.md');
const font = path.join(__dirname, '..', 'media', 'fonts', 'Vazirmatn-Variable.woff2');
const SVG_MEDIA = 'data:image/svg+xml;base64,';

function decodeImage(payload) {
  assert.ok(isDiagramImage(payload));
  return Buffer.from(payload.slice(DIAGRAM_IMAGE_PREFIX.length), 'base64').toString('utf8');
}

async function fixtureServer(t, html) {
  const server = createServer(async (request, response) => {
    try {
      if (request.url === '/') {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; script-src 'nonce-test-script' 'strict-dynamic'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; base-uri 'none'; form-action 'none'",
        });
        response.end(html);
        return;
      }
      if (request.url === '/font.woff2') {
        response.writeHead(200, { 'Content-Type': 'font/woff2' });
        response.end(await fs.readFile(font));
        return;
      }
      if (!/^\/(?:chunks\/)?[\w.-]+\.js$/.test(request.url)) {
        response.writeHead(404).end();
        return;
      }
      const body = await fs.readFile(path.join(bundle, request.url.slice(1)));
      response.writeHead(200, { 'Content-Type': 'text/javascript' });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  return 'http://127.0.0.1:' + server.address().port;
}

test('SVG image envelope rejects malformed data and diagram configuration', () => {
  assert.equal(isDiagramImage(SVG_MEDIA + 'AAAA'), false);
  assert.equal(isDiagramImage('data:text/html;base64,PHN2Zz48L3N2Zz4='), false);
  assert.equal(isDiagramImage(SVG_MEDIA + 'PHN2Zz48L3N2Zz4==='), false);
  assert.equal(isDiagramImage(SVG_MEDIA + Buffer.from('<html><svg></svg>').toString('base64')), false);
  assert.equal(isDiagramImage(SVG_MEDIA + Buffer.from('<svg></svg>').toString('base64')), true);
  assert.equal(diagramSourceError('flowchart LR\n  A --> B'), null);
  assert.match(diagramSourceError('---\nconfig:\n  securityLevel: loose\n---\nflowchart LR\n  A --> B'), /disabled/);
  assert.match(diagramSourceError('%%{init: {}}%%\nflowchart LR\n  A --> B'), /disabled/);
});

test('renders diagrams as standalone offline SVG and refreshes live content', { timeout: 90_000 }, async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());

  const html = render(await fs.readFile(fixture, 'utf8')).html;
  const origin = await fixtureServer(t, '<!doctype html><meta charset="utf-8">'
    + '<style>@font-face{font-family:Vazirmatn;src:url(/font.woff2)} main{font-family:Vazirmatn, Arial,sans-serif} img{max-width:100%}</style>'
    + '<main dir="rtl">' + html + '</main><script type="module" nonce="test-script" src="/diagrams.js"></script>');
  const page = await browser.newPage();
  const unexpectedRequests = [];
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route('**/*', (route) => {
    if (route.request().url().startsWith(origin + '/')) return route.continue();
    unexpectedRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.MdReaderDiagrams);
  await page.evaluate(() => window.MdReaderDiagrams.refresh(document.querySelector('main'), { appearance: 'dark' }));
  const records = await page.evaluate(() => window.MdReaderDiagrams.exportAll(document.querySelector('main')));
  const indexes = records.map((record) => record.index);
  assert.deepEqual(indexes, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const diagrams = records.map((record) => decodeImage(record.payload));
  const diagramLabels = await page.evaluate((svgs) => svgs.map((svg) => {
    const dom = new DOMParser().parseFromString(svg, 'image/svg+xml');
    return Array.from(dom.querySelectorAll('text'), (node) => node.textContent);
  }), diagrams);
  const expectedLabels = ['هسته سیستم', 'سامانه', 'Document', 'Reading', 'DOCUMENT', 'چرخه انتشار',
    'Work', 'Mermaid', 'Release', 'Database'];
  for (const [index, label] of expectedLabels.entries()) assert.ok(diagramLabels[index].includes(label), label);
  const flowchart = diagrams[0];
  assert.ok(diagramLabels[0].includes('عرض التقرير'));
  assert.ok(diagramLabels[0].includes('اندازه'));
  assert.match(flowchart, /data:font\/woff2;base64/);
  for (const record of records) {
    assert.doesNotMatch(decodeImage(record.payload), /<(?:script|foreignObject|image)\b|\son\w+=/i);
  }

  // A light SVG from each supported diagram must decode in a browser's isolated img context.
  const widths = await page.evaluate(async (payloads) => {
    return Promise.all(payloads.map(async (payload) => {
      const image = new Image();
      image.src = payload;
      await image.decode();
      return image.naturalWidth;
    }));
  }, records.map((record) => record.payload));
  assert.ok(widths.every((width) => width > 0));

  await page.locator('figure.diagram').last().scrollIntoViewIfNeeded();
  await page.locator('.diagram-feedback').waitFor();
  assert.match(await page.locator('.diagram-feedback').innerText(), /syntax/);
  assert.match(await page.locator('figure.diagram').last().innerText(), /Broken/);

  const replacement = render('~~~mermaid\nflowchart LR\n  accTitle: Live document diagram\n  accDescr: An updated diagram after editing Markdown\n  A[Updated] --> B[Live]\n  click A "https://example.invalid/mermaid-link"\n~~~').html;
  await page.locator('main').evaluate((element, replacementHtml) => {
    element.innerHTML = replacementHtml;
    window.MdReaderDiagrams.refresh(element, { appearance: 'light' });
  }, replacement);
  await page.locator('.diagram-image').waitFor();
  assert.equal(await page.locator('.diagram-image').count(), 1);
  assert.equal(await page.locator('.diagram-image').getAttribute('alt'), 'Live document diagram');
  assert.equal(await page.locator('.diagram-image').getAttribute('aria-description'), 'An updated diagram after editing Markdown');
  const nextPayload = await page.locator('.diagram-image').getAttribute('src');
  assert.match(decodeImage(nextPayload), /Updated/);
  assert.doesNotMatch(decodeImage(nextPayload), /example\.invalid/);
  const downloadEvent = page.waitForEvent('download');
  await page.locator('.diagram-export').click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), 'diagram-1.svg');
  assert.match(await fs.readFile(await download.path(), 'utf8'), /Updated/);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpectedRequests, []);
});
