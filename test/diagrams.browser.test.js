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
  assert.equal(diagramSourceError('%%{init: {}}%%\nflowchart LR\n  A --> B'), null);
  assert.match(diagramSourceError('%%{init: {"__proto__":{"x":1}}}%%\nflowchart LR\n  A --> B'), /forbidden/);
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

test('supports safe Mermaid init directives, warns on ignored options, isolates config, and rejects malformed directives', { timeout: 90_000 }, async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());

  const issue22Markdown = [
    '## Exact issue #22 diagram',
    '```mermaid',
    '%%{init: {"theme":"base","flowchart":{"curve":"linear","nodeSpacing":44,"rankSpacing":48}}}%%',
    'flowchart TD',
    '    A[Application] --> B[Database]',
    '',
    '    classDef app fill:#dbeafe,stroke:#2563eb,color:#172554',
    '    classDef db fill:#dcfce7,stroke:#16a34a,color:#14532d',
    '',
    '    class A app',
    '    class B db',
    '```',
    '',
    '## Consecutive diagram without directive (isolation check)',
    '```mermaid',
    'flowchart TD',
    '    A[Application] --> B[Database]',
    '```',
    '',
    '## Mixed safe and unsafe directive with Persian RTL labels',
    '```mermaid',
    '%%{init: {"theme":"forest","securityLevel":"loose","themeCSS":"body{background:url(https://example.invalid/x)}","htmlLabels":true,"flowchart":{"curve":"step","nodeSpacing":40,"htmlLabels":true}}}%%',
    'flowchart LR',
    '    A["سرویس اصلی"] -->|درخواست| B["پایگاه داده"]',
    '```',
    '',
    '## Malformed directive (fail closed)',
    '```mermaid',
    '%%{init: {theme: base}}%%',
    'flowchart TD',
    '    X[ShouldNotRender] --> Y[SafeFallback]',
    '```',
    '',
    '## Prototype pollution attempt (fail closed)',
    '```mermaid',
    '%%{init: {"__proto__":{"securityLevel":"loose"},"theme":"base"}}%%',
    'flowchart TD',
    '    P[Pollute] --> Q[Blocked]',
    '```',
  ].join('\n');

  const html = render(issue22Markdown).html;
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

  const figures = page.locator('figure.diagram');
  assert.equal(await figures.count(), 5);
  for (let i = 0; i < 5; i++) {
    await figures.nth(i).scrollIntoViewIfNeeded();
  }

  // Diagram 0 (exact issue #22): renders cleanly with no warning, preserves classDef fills and base theme.
  await figures.nth(0).locator('.diagram-image').waitFor({ timeout: 30_000 });
  assert.equal(await figures.nth(0).locator('.diagram-warning').count(), 0);
  const svg0 = decodeImage(await figures.nth(0).locator('.diagram-image').getAttribute('src'));
  assert.match(svg0, /Application/);
  assert.match(svg0, /Database/);
  assert.match(svg0, /rgb\(219, 234, 254\)/);
  assert.match(svg0, /rgb\(220, 252, 231\)/);
  assert.doesNotMatch(svg0, /<(?:script|foreignObject)\b/i);

  // Diagram 1 (no directive after issue #22): must receive dark appearance theme, NOT leak Diagram 0's base theme/spacing.
  await figures.nth(1).locator('.diagram-image').waitFor({ timeout: 30_000 });
  const svg1Dark = decodeImage(await figures.nth(1).locator('.diagram-image').getAttribute('src'));
  assert.notEqual(svg1Dark, svg0);
  assert.doesNotMatch(svg1Dark, /rgb\(219, 234, 254\)/);

  // Diagram 2 (mixed safe + unsafe + Persian labels): renders with embedded Vazirmatn and shows accessible warning.
  await figures.nth(2).locator('.diagram-image').waitFor({ timeout: 30_000 });
  const warning2 = figures.nth(2).locator('.diagram-warning');
  await warning2.waitFor();
  assert.equal(await warning2.getAttribute('role'), 'note');
  const warningText = await warning2.innerText();
  assert.match(warningText, /Ignored unsupported Mermaid configuration/);
  assert.match(warningText, /securityLevel/);
  assert.match(warningText, /themeCSS/);
  const svg2 = decodeImage(await figures.nth(2).locator('.diagram-image').getAttribute('src'));
  const svg2Texts = await page.evaluate((svg) => {
    const dom = new DOMParser().parseFromString(svg, 'image/svg+xml');
    return Array.from(dom.querySelectorAll('text'), (node) => node.textContent);
  }, svg2);
  assert.ok(svg2Texts.some((text) => text.includes('سرویس اصلی')), 'expected Persian node label in SVG');
  assert.ok(svg2Texts.some((text) => text.includes('پایگاه داده')), 'expected Persian target label in SVG');
  assert.match(svg2, /data:font\/woff2;base64/);
  assert.doesNotMatch(svg2, /example\.invalid|<(?:script|foreignObject|image)\b|\son\w+=/i);

  // Diagram 3 (malformed JSON) and Diagram 4 (prototype pollution): fail closed with escaped source visible.
  await figures.nth(3).locator('.diagram-feedback').waitFor();
  assert.equal(await figures.nth(3).locator('.diagram-image').count(), 0);
  assert.match(await figures.nth(3).locator('.diagram-feedback').innerText(), /valid JSON/i);
  assert.match(await figures.nth(3).locator('.diagram-source').innerText(), /ShouldNotRender/);

  await figures.nth(4).locator('.diagram-feedback').waitFor();
  assert.equal(await figures.nth(4).locator('.diagram-image').count(), 0);
  assert.match(await figures.nth(4).locator('.diagram-feedback').innerText(), /forbidden property/i);
  assert.equal(await page.evaluate(() => ({}).securityLevel), undefined);

  // Theme switch (dark -> light) updates the non-directive diagram while keeping directive config isolated.
  await page.evaluate(() => window.MdReaderDiagrams.refresh(document.querySelector('main'), { appearance: 'light' }));
  await figures.nth(1).locator('.diagram-image').waitFor({ timeout: 30_000 });
  const svg1Light = decodeImage(await figures.nth(1).locator('.diagram-image').getAttribute('src'));
  assert.notEqual(svg1Light, svg1Dark, 'switching light/dark must re-render default-themed diagram');

  // Verify Diagram 1 rendered after Diagram 0 matches a clean standalone default render (zero leakage).
  const standaloneHtml = render('```mermaid\nflowchart TD\n    A[Application] --> B[Database]\n```').html;
  const standaloneSvg = await page.evaluate(async (markup) => {
    const temp = document.createElement('div');
    temp.style.fontFamily = getComputedStyle(document.querySelector('main')).fontFamily;
    temp.innerHTML = markup;
    document.body.appendChild(temp);
    window.MdReaderDiagrams.refresh(temp, { appearance: 'light' });
    const exported = await window.MdReaderDiagrams.exportAll(temp);
    temp.remove();
    return exported[0]?.payload || '';
  }, standaloneHtml);
  const normalizeIds = (svg) => svg.replace(/mdreader-svg-\d+/g, 'mdreader-svg-X');
  assert.equal(normalizeIds(svg1Light), normalizeIds(decodeImage(standaloneSvg)), 'directive settings must not leak to subsequent diagrams');

  // Verify validated directive theme and curve settings actually take effect in rendered SVG.
  const themedCurveHtml = render('```mermaid\n%%{init: {"theme":"forest","flowchart":{"curve":"basis","nodeSpacing":44,"rankSpacing":48}}}%%\nflowchart TD\n    A[Application] --> B[Service]\n    A --> C[Cache]\n    B --> D[Database]\n    C --> D\n```').html;
  const themedCurveSvg = await page.evaluate(async (markup) => {
    const temp = document.createElement('div');
    temp.style.fontFamily = getComputedStyle(document.querySelector('main')).fontFamily;
    temp.innerHTML = markup;
    document.body.appendChild(temp);
    window.MdReaderDiagrams.refresh(temp, { appearance: 'light' });
    const exported = await window.MdReaderDiagrams.exportAll(temp);
    temp.remove();
    return exported[0]?.payload || '';
  }, themedCurveHtml);
  const forestSvg = decodeImage(themedCurveSvg);
  // Mermaid's forest theme uses distinct green fills (e.g. rgb(205, 228, 152) = #cde498) vs default/base.
  assert.match(forestSvg, /rgb\(205, 228, 152\)/, 'validated theme directive must take effect in rendered SVG');

  // SVG download works for directive-configured diagram.
  const downloadEvent = page.waitForEvent('download');
  await figures.nth(0).locator('.diagram-export').click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), 'diagram-1.svg');
  assert.match(await fs.readFile(await download.path(), 'utf8'), /Application/);

  // exportAll (for print) exports the 3 valid diagrams (indexes 0, 1, 2) and skips the 2 failed diagrams.
  const printExports = await page.evaluate(() => window.MdReaderDiagrams.exportAll(document.querySelector('main')));
  assert.deepEqual(printExports.map((r) => r.index), [0, 1, 2]);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(unexpectedRequests, []);
});

test('Mermaid cache reuses rendered SVG without sharing warnings across different original directives', { timeout: 90_000 }, async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());

  const body = 'flowchart LR\n    A[CacheCheck] --> B[Target]';
  const clean = '```mermaid\n%%{init: {"theme":"base"}}%%\n' + body + '\n```';
  const ignoredSec = '```mermaid\n%%{init: {"theme":"base","securityLevel":"loose"}}%%\n' + body + '\n```';
  const ignoredCss = '```mermaid\n%%{init: {"theme":"base","themeCSS":"body{display:none}"}}%%\n' + body + '\n```';

  // Order 1: clean first, then two different ignored property sets, then clean again.
  const htmlOrder1 = render([clean, ignoredSec, ignoredCss, clean].join('\n\n')).html;
  const origin = await fixtureServer(t, '<!doctype html><meta charset="utf-8">'
    + '<style>@font-face{font-family:Vazirmatn;src:url(/font.woff2)} main{font-family:Vazirmatn, Arial,sans-serif}</style>'
    + '<main dir="ltr">' + htmlOrder1 + '</main><script type="module" nonce="test-script" src="/diagrams.js"></script>');
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto(origin);
  await page.waitForFunction(() => window.MdReaderDiagrams);
  await page.evaluate(() => window.MdReaderDiagrams.refresh(document.querySelector('main'), { appearance: 'light' }));

  const figs = page.locator('figure.diagram');
  for (let i = 0; i < 4; i++) {
    await figs.nth(i).scrollIntoViewIfNeeded();
    await figs.nth(i).locator('.diagram-image').waitFor({ timeout: 30_000 });
  }

  const payloads1 = [];
  for (let i = 0; i < 4; i++) payloads1.push(await figs.nth(i).locator('.diagram-image').getAttribute('src'));
  // Exact same cached SVG payload reused across all four identical effective configs.
  assert.equal(payloads1[1], payloads1[0]);
  assert.equal(payloads1[2], payloads1[0]);
  assert.equal(payloads1[3], payloads1[0]);

  assert.equal(await figs.nth(0).locator('.diagram-warning').count(), 0);
  assert.match(await figs.nth(1).locator('.diagram-warning').innerText(), /securityLevel/);
  assert.doesNotMatch(await figs.nth(1).locator('.diagram-warning').innerText(), /themeCSS/);
  assert.match(await figs.nth(2).locator('.diagram-warning').innerText(), /themeCSS/);
  assert.doesNotMatch(await figs.nth(2).locator('.diagram-warning').innerText(), /securityLevel/);
  assert.equal(await figs.nth(3).locator('.diagram-warning').count(), 0);

  // Order 2: document replacement with ignored-first followed by clean, and appearance switch light -> dark.
  const htmlOrder2 = render([ignoredSec, clean, ignoredCss].join('\n\n')).html;
  await page.locator('main').evaluate((el, markup) => {
    el.innerHTML = markup;
    window.MdReaderDiagrams.refresh(el, { appearance: 'dark' });
  }, htmlOrder2);
  for (let i = 0; i < 3; i++) {
    await figs.nth(i).scrollIntoViewIfNeeded();
    await figs.nth(i).locator('.diagram-image').waitFor({ timeout: 30_000 });
  }
  const srcA = await figs.nth(0).locator('.diagram-image').getAttribute('src');
  const srcB = await figs.nth(1).locator('.diagram-image').getAttribute('src');
  const srcC = await figs.nth(2).locator('.diagram-image').getAttribute('src');
  assert.equal(srcB, srcA);
  assert.equal(srcC, srcA);
  assert.match(await figs.nth(0).locator('.diagram-warning').innerText(), /securityLevel/);
  assert.equal(await figs.nth(1).locator('.diagram-warning').count(), 0, 'clean diagram must not inherit cached warning');
  assert.match(await figs.nth(2).locator('.diagram-warning').innerText(), /themeCSS/);
  assert.deepEqual(pageErrors, []);
});
