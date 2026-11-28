'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const { shell } = require('../src/shell');
const { render } = require('../src/render');

const origin = 'http://127.0.0.1:34910';
const nonce = 'fixture-script';
const media = path.join(__dirname, '..', 'media');
const settings = { appearance: 'light', mode: 'auto', fontSize: 18,
  fontFamily: 'Vazirmatn, Tahoma', codeFontFamily: 'Consolas', lineHeight: 1.8, documentWidth: 980 };
const css = '/viewer.css';
const js = '/viewer.js';
const navigation = '/navigation.js';

function fillDocument(page, markdown, revision = 1) {
  return page.evaluate((data) => window.postMessage(data), { type: 'render', revision, ...settings, ...render(markdown) });
}

function applySettings(page, changes) {
  return page.evaluate((data) => window.postMessage(data), { type: 'settings', ...settings, ...changes });
}

test('webview navigation, multilingual search, controls and accessible themes', { timeout: 90_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1010, height: 550 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.posts = [];
    let state;
    window.acquireVsCodeApi = () => ({
      postMessage: (message) => window.posts.push(message),
      setState: (value) => { state = value; },
      getState: () => state,
    });
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin);
    if (url.pathname === '/') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: shell({
        css, js, navigation, nonce,
        csp: "default-src 'none'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      }) });
    } else if ([css, js, navigation].includes(url.pathname)) {
      await route.fulfill({ contentType: url.pathname === css ? 'text/css' : 'text/javascript',
        body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else if (url.pathname === '/fonts/Vazirmatn-Variable.woff2') {
      await route.fulfill({ contentType: 'font/woff2', body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.posts.some((message) => message.type === 'ready'));
  const wide = '| ' + Array.from({ length: 16 }, (_, index) => 'ستون ' + (index + 1)).join(' | ') + ' |';
  const divider = '| ' + Array.from({ length: 16 }, () => '---:').join(' | ') + ' |';
  const markdown = [
    '# راهنما', 'پیشنهاد: **كتاب** API و کِتاب API.', '### بخش', '## بخش', '[پرونده](other.md#هدف)',
    '![جایگزین](missing.png)', '# Docs',
    '~~~js', 'const command = "read";', '~~~',
    wide, divider, wide, ...Array.from({ length: 55 }, () => 'A paragraph to make scroll position observable.'),
  ].join('\n\n').replace(wide + '\n\n' + divider + '\n\n' + wide, wide + '\n' + divider + '\n' + wide)
    .replace('~~~js\n\nconst command = "read";\n\n~~~', '~~~js\nconst command = "read";\n~~~');
  await fillDocument(page, markdown);
  await page.locator('#content h1').first().waitFor();
  await page.getByRole('button', { name: 'Outline', exact: true }).click();
  assert.equal(await page.locator('#outline ol ol').count(), 1);
  const duplicate = page.getByRole('navigation').getByRole('link', { name: 'بخش', exact: true }).nth(1);
  await duplicate.click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'بخش-1');
  const docs = page.getByRole('navigation').getByRole('link', { name: 'Docs' });
  await docs.click();
  await page.waitForFunction(() => document.querySelector('#outline [aria-current="location"]')?.textContent === 'Docs');

  await page.keyboard.press('Control+f');
  const find = page.getByRole('searchbox');
  await find.fill('کتاب api');
  await page.waitForFunction(() => document.getElementById('search-count').textContent === '1 / 2');
  assert.equal(await page.evaluate(() => CSS.highlights.get('reader-results').size), 2);
  await find.press('Enter');
  assert.equal(await page.locator('#search-count').textContent(), '2 / 2');
  await find.press('Shift+Enter');
  assert.equal(await page.locator('#search-count').textContent(), '1 / 2');
  await find.fill('absent');
  await page.waitForFunction(() => document.getElementById('search-count').textContent === 'No matches');
  await find.press('Escape');
  assert.equal(await page.getByRole('button', { name: 'Find', exact: true }).getAttribute('aria-expanded'), 'false');

  await page.getByRole('link', { name: 'پرونده' }).click();
  await page.getByRole('img', { name: /Image unavailable/ }).waitFor();
  await page.getByRole('button', { name: 'Copy code' }).click();
  await page.getByRole('button', { name: 'Edit Source' }).click();
  await page.getByRole('button', { name: 'Print' }).click();
  await page.getByRole('button', { name: 'Right-to-left text direction' }).click();
  await page.getByRole('button', { name: 'Larger text' }).click();
  await page.getByRole('combobox', { name: 'Appearance' }).selectOption('dark');
  assert.deepEqual((await page.evaluate(() => window.posts)).slice(-7), [
    { type: 'link', href: 'other.md#%D9%87%D8%AF%D9%81' },
    { type: 'copyCode', value: 'const command = "read";\n' },
    { type: 'editSource', value: undefined },
    { type: 'print', diagrams: [], revision: 1 },
    { type: 'setMode', value: 'rtl' },
    { type: 'setFontSize', value: 19 },
    { type: 'setAppearance', value: 'dark' },
  ]);

  for (const appearance of ['light', 'dark']) {
    await applySettings(page, { appearance });
    await page.locator('body[data-appearance="' + appearance + '"]').waitFor();
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(scan.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map((node) => node.target) })), []);
  }
  await page.evaluate(() => {
    document.body.classList.add('vscode-high-contrast');
    document.body.style.setProperty('--vscode-editor-background', 'rgb(0, 0, 0)');
    document.body.style.setProperty('--vscode-editor-foreground', 'rgb(255, 255, 255)');
    document.body.style.setProperty('--vscode-focusBorder', 'rgb(255, 255, 0)');
  });
  assert.equal(await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor), 'rgb(0, 0, 0)');
  await page.setViewportSize({ width: 380, height: 590 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 380));
  assert.ok(await page.locator('.table-scroll').evaluate((table) => table.scrollWidth > table.clientWidth));
  await fillDocument(page, '# عنوان تازه\n\nPreview', 2);
  await page.getByRole('heading', { name: 'عنوان تازه' }).waitFor();
  assert.equal(await page.locator('#outline-list a').count(), 1);
  assert.deepEqual(pageErrors, []);
});
