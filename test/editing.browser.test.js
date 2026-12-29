'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { shell } = require('../src/shell');
const { applyChange, applicableChange } = require('../src/editing');
const { render } = require('../src/render');
const { languagePayload } = require('../src/i18n');

test('lazy Source and Visual editing share revisioned text and preserve opaque Markdown', { timeout: 45_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const client = await page.context().newCDPSession(page);
  await client.send('Performance.enable');
  const heapMiB = async () => {
    const { metrics } = await client.send('Performance.getMetrics');
    return Number((metrics.find(({ name }) => name === 'JSHeapUsedSize').value / (1024 * 1024)).toFixed(2));
  };
  const errors = [];
  const editorAssets = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34911';
  const root = path.resolve(__dirname, '..');
  const nonce = 'edit-fixture';
  const session = '2cbabc58-fa8f-444d-a8fc-f290695476f9';
  const untouched = [
    '---\ntitle: "نمونه"\n---',
    '```mermaid\nflowchart TD\n A --> B\n```',
    '> [!NOTE]\n> preserve spacing ',
    'A footnote[^one] and $x^2$.\n\n[^one]: detail',
    '<img src=x onerror="window.pastedXss = true">',
  ].join('\n\n');
  let source = untouched + '\n\nA paragraph کلید\u200cواژه.\n\n| API | فارسی |\n| --- | ---: |\n| One | دو |\n';
  let revision = 0;
  let hold = false;
  let heldEdit;
  let saved = '';
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = () => ({
    type: 'render', editorAvailable: true, revision, ...render(source), mode: 'auto', fontSize: 17,
    appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorEdit') {
      assert.equal(applicableChange(source, message.change), true);
      if (hold) { heldEdit = message; return; }
      assert.equal(message.revision, revision);
      source = applyChange(source, message.change);
      revision++;
      await push(state({ request: message.request, accepted: true }));
      await push(preview());
    }
    if (message.type === 'editorSave' && message.revision === revision) {
      saved = source;
      await push(state({ dirty: false }));
    }
  });
  await page.addInitScript(() => {
    window.MdReaderHost = {
      isDesktop: true,
      postMessage: window.hostMessage,
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin);
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'desktop', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    if (/^\/dist\/(?:editor\.js|chunks\/[\w.-]+\.js)$/.test(url.pathname)) editorAssets.push(url.pathname);
    if (!/^\/(?:media\/(?:viewer\.(?:js|css)|navigation\.js|fonts\/[\w.-]+\.woff2)|dist\/(?:editor\.js|chunks\/[\w.-]+\.js))$/.test(url.pathname)) {
      return route.fulfill({ status: 404 });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });
  const readerStarted = performance.now();
  await page.goto(origin);
  await page.locator('#content table').waitFor();
  const reader = { ms: Math.round(performance.now() - readerStarted), heapMiB: await heapMiB() };
  assert.deepEqual(editorAssets, []);
  const rawStarted = performance.now();
  await page.locator('#edit').click();
  const raw = page.locator('#markdown-source');
  await raw.waitFor();
  const sourceEditor = { ms: Math.round(performance.now() - rawStarted), heapMiB: await heapMiB() };
  assert.equal(await raw.inputValue(), source);
  assert.ok(editorAssets.includes('/dist/editor.js'));
  assert.equal(editorAssets.some((asset) => asset.includes('visual-editor')), false);
  const replacement = source.replace('A paragraph', 'ویرایش متن');
  await raw.dispatchEvent('compositionstart');
  await raw.fill(replacement);
  assert.equal(revision, 0);
  await raw.dispatchEvent('compositionend');
  await page.getByRole('button', { name: 'Live preview', exact: true }).click();
  await page.locator('#content').getByText('ویرایش متن کلید‌واژه.').waitFor();

  const visualStarted = performance.now();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block p', { hasText: 'ویرایش متن' }).click();
  const prose = page.locator('.ProseMirror');
  await prose.waitFor();
  const visualEditor = { ms: Math.round(performance.now() - visualStarted), heapMiB: await heapMiB() };
  assert.equal(await page.getByRole('button', { name: 'Edit the source of this block' }).count() >= 4, true);
  await prose.press('Control+a');
  const editStarted = performance.now();
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await prose.locator('strong').waitFor();
  const renderedBold = page.locator('#content strong', { hasText: 'ویرایش' });
  await renderedBold.waitFor();
  t.diagnostic(JSON.stringify({ reader, sourceEditor, visualEditor, editToPreviewMs: Math.round(performance.now() - editStarted) }));
  assert.ok(source.startsWith(untouched));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await renderedBold.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await renderedBold.waitFor();

  await prose.evaluate((element) => {
    const data = new DataTransfer();
    data.setData('text/plain', ' pasted');
    data.setData('text/html', '<img src=x onerror="window.pastedXss=true">');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.getElementById('content').textContent.includes('pasted'));
  assert.equal(await page.evaluate(() => window.pastedXss), undefined);
  assert.ok(source.startsWith(untouched));

  await page.locator('#markdown-visual .visual-block td').first().click();
  await page.getByRole('button', { name: 'Add column', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#content tr')?.children.length === 3);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert.equal(saved, source);

  await page.locator('#edit').click();
  hold = true;
  await raw.fill(source + '\nUnsent draft');
  while (!heldEdit) await new Promise((resolve) => setTimeout(resolve, 20));
  source += '\nAnother editor update';
  revision++;
  await push(state({ request: heldEdit.request, accepted: false }));
  await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor();
  assert.match(await raw.inputValue(), /Unsent draft/);
  await page.getByRole('button', { name: 'Load current text', exact: true }).click();
  assert.equal(await raw.inputValue(), source);
  assert.deepEqual(errors, []);
});
