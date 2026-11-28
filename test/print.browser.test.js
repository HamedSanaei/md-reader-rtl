'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { PrintFiles } = require('../src/print');
const { render } = require('../src/render');
const { readerSettings } = require('../src/settings');

const root = path.join(__dirname, '..');
const example = path.join(__dirname, 'fixtures', 'preview.md');

test('local print preserves fonts, assets, direction, wide tables, and pagination', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined });
  const page = await browser.newPage({ viewport: { width: 673, height: 990 } });
  t.after(() => browser.close());

  const settings = readerSettings({ fontSize: 16, fontFamily: 'Vazirmatn, sans-serif' }, 'auto');
  const cells = 12;
  const header = '| ' + Array.from({ length: cells }, (_, i) => 'ستون ' + (i + 1)).join(' | ') + ' |';
  const alignment = '|' + ' ---: |'.repeat(cells);
  const row = '|' + ' api_value_with_long_identifier |'.repeat(cells);
  const body = [
    await fs.readFile(example, 'utf8'),
    '## تصویر محلی',
    '![Sample local graphic](sample.png)',
    '## جدول گسترده',
    [header, alignment, ...Array.from({ length: 14 }, () => row)].join('\n'),
    '## ادامهٔ مستند',
    ...Array.from({ length: 36 }, () => 'این پاراگراف طولانی برای بررسی صفحه‌بندی سند و حفظ پیوستگی متن در خروجی چاپ استفاده می‌شود.'),
  ].join('\n\n');

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'md-reader-pdf-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const picture = path.join(directory, 'sample.png');
  const sourcePicture = path.join(root, 'media', 'icon.png');
  const { html, dir } = render(body, { resolveImage: () => pathToFileURL(picture).href });
  await fs.copyFile(sourcePicture, picture);
  const print = new PrintFiles(path.join(root, 'media'), path.join(root, 'dist', 'katex', 'katex.min.css'));
  t.after(() => print.dispose());
  // Mermaid's browser suite separately verifies that exportAll produces decodable Mermaid SVGs.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="65" viewBox="0 0 360 65">'
    + '<rect x="8" y="8" width="100" height="46" rx="4" fill="#e5f2fb" stroke="#2b5980"/>'
    + '<text x="58" y="35" text-anchor="middle" fill="#182b42">درخواست</text>'
    + '<path d="M108 31H248l-8-5m8 5l-8 5" stroke="#2b5980" fill="none"/>'
    + '<rect x="252" y="8" width="100" height="46" rx="4" fill="#e5f2fb" stroke="#2b5980"/>'
    + '<text x="302" y="35" text-anchor="middle" fill="#182b42">پاسخ</text></svg>';
  const file = await print.create({
    html, dir, settings, title: 'آزمون چاپ.md',
    diagrams: [{ index: 0, payload: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') }],
  });
  const external = [];
  page.on('request', (request) => {
    if (/^https?:/i.test(request.url())) external.push(request.url());
  });
  await page.addInitScript(() => { window.print = () => { window.printRequested = true; }; });
  await page.emulateMedia({ media: 'print' });
  await page.goto(pathToFileURL(file).href);
  await page.waitForFunction(() => window.printRequested);
  await page.evaluate(() => document.fonts.ready);
  const layout = await page.evaluate(() => {
    const content = document.getElementById('content');
    const tables = [...content.querySelectorAll('table')];
    return {
      direction: getComputedStyle(content).direction,
      codeDirection: getComputedStyle(content.querySelector('pre')).direction,
      imageWidths: [...document.images].map((image) => image.naturalWidth),
      font: document.fonts.check('16px Vazirmatn', 'سلام'),
      mathFont: [...document.fonts].some((font) => font.family.startsWith('KaTeX') && font.status === 'loaded'),
      tableColumns: tables.at(-1).rows[0].cells.length,
      noOverflow: tables.every((table) => table.getBoundingClientRect().width <= content.clientWidth + 1),
    };
  });
  assert.equal(layout.direction, 'rtl');
  assert.equal(layout.codeDirection, 'ltr');
  assert.equal(layout.imageWidths.length, 2);
  assert.ok(layout.imageWidths.every(Boolean));
  assert.ok(layout.font && layout.mathFont);
  assert.equal(layout.tableColumns, cells);
  assert.ok(layout.noOverflow);
  assert.deepEqual(external, []);

  const pdf = await page.pdf({ path: process.env.MD_READER_TEST_PDF, format: 'A4', printBackground: true });
  assert.match(pdf.subarray(0, 6).toString(), /^%PDF-/);
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) || []).length > 2);
});
