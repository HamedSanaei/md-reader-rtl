'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const { shell } = require('../src/shell');
const { render } = require('../src/render');
const { languagePayload } = require('../src/i18n');
const { readerSettings } = require('../src/settings');

const origin = 'http://127.0.0.1:34910';
const nonce = 'fixture-script';
const media = path.join(__dirname, '..', 'media');
const settings = { appearance: 'light', mode: 'auto', fontSize: 18,
  fontFamily: 'Vazirmatn, Tahoma', codeFontFamily: 'Consolas', lineHeight: 1.8, documentWidth: 980 };
const css = '/viewer.css';
const js = '/viewer.js';
const navigation = '/navigation.js';
const diagrams = '/dist/diagrams.js';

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
        css, js, navigation, diagrams, nonce,
        csp: "default-src 'none'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      }) });
    } else if ([css, js, navigation].includes(url.pathname)) {
      await route.fulfill({ contentType: url.pathname === css ? 'text/css' : 'text/javascript',
        body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else if (url.pathname === diagrams || /^\/dist\/chunks\/[\w.-]+\.js$/.test(url.pathname)) {
      await route.fulfill({ contentType: 'text/javascript',
        body: await fs.readFile(path.join(media, '..', url.pathname.slice(1))) });
    } else if (['/fonts/Vazirmatn-Variable.woff2', '/fonts/Dastkhat-Variable.woff2'].includes(url.pathname)) {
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
  await page.setViewportSize({ width: 1200, height: 720 });
  await page.evaluate(() => document.body.classList.remove('vscode-high-contrast'));
  await fillDocument(page, '# راهنمای مطالعه\n\nمتن فارسی در کنار Markdown و مسیر فایل.\n\n## نمونه\n\nRead the setup guide before running the project.', 3);
  await page.locator('#content h1').filter({ hasText: 'راهنمای مطالعه' }).waitFor();
  const fileContext = { sessionId: '8599b350-1296-4d15-ade3-a3033027ab23', generation: 1, fileNavigationOpen: false };
  await applySettings(page, { ...readerSettings({ widthMode: 'percentage', widthPercent: 70, fontPreset: 'dastkhat', appearance: 'dark' }), ui: languagePayload('fa'), fileContext });
  await page.locator('html[lang="fa"][dir="rtl"]').waitFor();
  await page.getByRole('button', { name: 'فایل‌ها', exact: true }).click();
  await page.waitForFunction(() => window.posts.at(-1)?.type === 'fileTree');
  await page.evaluate(() => window.postMessage({
    type: 'fileTree', ...window.posts.at(-1), breadcrumb: 'پوشه/صفحه.md',
    root: { id: '1', label: 'صفحه.md', active: true, children: [
      { id: '2', label: 'دیگر', path: './nested/دیگر.md', expandable: true },
    ] },
  }));
  await page.locator('#files-list [aria-current="page"]').waitFor();
  const treeSnapshot = {
    breadcrumb: 'پوشه/صفحه.md',
    root: { id: '1', label: 'صفحه.md', active: true, children: [{ id: '2', label: 'دیگر' }] },
  };
  await page.locator('#files-list button[data-id="2"][data-action="open"]').click();
  const navigationRequest = await page.evaluate(() => window.posts.at(-1));
  await applySettings(page, {
    ...readerSettings({ widthMode: 'percentage', widthPercent: 70, fontPreset: 'dastkhat', appearance: 'dark', fontSize: 20 }),
    ui: languagePayload('fa'), fileContext, refreshFiles: true,
  });
  await page.waitForFunction(() => document.body.style.getPropertyValue('--fs') === '20px');
  assert.equal(await page.evaluate(() => window.posts.at(-1).request), navigationRequest.request);
  assert.equal(await page.locator('#files-list').evaluate((list) => list.inert), true);
  await page.evaluate(({ navigationRequest, treeSnapshot }) => window.postMessage({ ...navigationRequest, ...treeSnapshot }),
    { navigationRequest, treeSnapshot });
  await page.waitForFunction((request) => window.posts.at(-1).action === 'list' && window.posts.at(-1).request > request,
    navigationRequest.request);
  await page.evaluate((snapshot) => window.postMessage({ ...window.posts.at(-1), ...snapshot }), treeSnapshot);
  await page.locator('#files-list [aria-current="page"]').waitFor();
  const ratio = await page.locator('#content').evaluate((element) => {
    const sidebar = document.getElementById('outline');
    return element.getBoundingClientRect().width /
      (element.parentElement.getBoundingClientRect().width - sidebar.getBoundingClientRect().width);
  });
  assert.ok(Math.abs(ratio - 0.7) < 0.015, 'percentage of reader pane after sidebar: ' + ratio);
  assert.equal(await page.locator('#content').getAttribute('dir'), 'rtl');
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => [...document.fonts].find((font) => font.family === 'Dastkhat').status), 'loaded');
  await page.getByRole('button', { name: 'تنظیمات', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const slider = dialog.getByRole('slider');
  await slider.focus();
  await slider.press('ArrowRight');
  await page.waitForFunction(() => window.posts.at(-1)?.value?.widthPercent === 71);
  await dialog.locator('[data-reset="layout"]').click();
  assert.equal(await page.evaluate(() => window.posts.at(-1).value.widthMode), 'default');
  const settingsScan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  assert.deepEqual(settingsScan.violations.map(({ id }) => id), []);
  await applySettings(page, {
    ...readerSettings({ fontPreset: 'custom', fontFamily: 'Md Reader Fixture Font Does Not Exist' }),
    ui: languagePayload('fa'),
  });
  await page.waitForFunction(() => document.getElementById('font-status').textContent.includes('پیدا نشد'));
  assert.match(await page.locator('#content').evaluate((content) => getComputedStyle(content).fontFamily), /Vazirmatn/);
  await applySettings(page, {
    ...readerSettings({ widthMode: 'percentage', widthPercent: 70, fontPreset: 'dastkhat', appearance: 'dark' }),
    ui: languagePayload('fa'),
  });
  await dialog.press('Escape');
  const capture = process.env.MD_READER_V3_SCREENSHOTS;
  if (capture) {
    await fs.mkdir(capture, { recursive: true });
    await page.screenshot({ path: path.join(capture, 'reader-fa.png') });
  }
  await applySettings(page, { ...readerSettings({ widthMode: 'full', appearance: 'light' }), ui: languagePayload('en') });
  await page.locator('html[lang="en"][dir="ltr"]').waitFor();
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  if (capture) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.screenshot({ path: path.join(capture, 'settings-en.png') });
    await page.getByRole('dialog').press('Escape');
  }
  await fillDocument(page, '# Same language edit\n\n![alt <unsafe>](https://example.invalid/no.png)', 4);
  await page.locator('#content h1').filter({ hasText: 'Same language edit' }).waitFor();
  await applySettings(page, { ...readerSettings({}), ui: languagePayload('ar') });
  await page.getByRole('img', { name: /الصورة غير متاحة/ }).waitFor();
  await fillDocument(page, '# Same language edit 2\n\n![other](https://example.invalid/no.png)', 5);
  await page.getByRole('img', { name: /الصورة غير متاحة.*other/ }).waitFor();

  // Hold the real Mermaid render while a settings-only change replaces its preview state.
  await page.evaluate(() => {
    const load = document.fonts.load.bind(document.fonts);
    const pending = new Promise((resolve) => { window.__resumeMermaid = resolve; });
    document.fonts.load = async (...args) => {
      if (args[0] === '400 16px Vazirmatn') {
        window.__mermaidWaiting = true;
        await pending;
      }
      return load(...args);
    };
  });
  const printButton = page.locator('#print');
  const printsBefore = await page.evaluate(() => window.posts.filter(({ type }) => type === 'print').length);
  await fillDocument(page, '# Deferred export\n\n~~~mermaid\ngraph TD\n A["سلام"] --> B["پایان"]\n~~~', 6);
  await page.getByRole('heading', { name: 'Deferred export' }).waitFor();
  await printButton.click();
  await page.waitForFunction(() => window.__mermaidWaiting && document.getElementById('print').disabled);
  await applySettings(page, { ui: languagePayload('fa') });
  await page.locator('html[lang="fa"]').waitFor();
  await page.evaluate(() => window.__resumeMermaid());
  await page.waitForFunction((retryMessage) => document.getElementById('reader-status').textContent === retryMessage &&
    !document.getElementById('print').disabled, languagePayload('fa').messages.pdfChanged);
  assert.equal(await page.evaluate(() => window.posts.filter(({ type }) => type === 'print').length), printsBefore);

  await printButton.click();
  await page.waitForFunction((count) => window.posts.filter(({ type }) => type === 'print').length === count + 1, printsBefore);
  const retry = await page.evaluate(() => window.posts.findLast(({ type }) => type === 'print'));
  assert.equal(retry.revision, 6);
  assert.equal(retry.diagrams.length, 1);
  assert.equal(retry.diagrams[0].index, 0);
  assert.match(retry.diagrams[0].payload, /^data:image\/svg\+xml;base64,/);
  assert.deepEqual(pageErrors, []);
});

test('desktop update banner is non-blocking, focus-safe, localized, accessible, and wires opt-out actions', { timeout: 45_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1000, height: 640 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.posts = [];
    window.MdReaderHost = {
      isDesktop: true,
      postMessage: (message) => window.posts.push(message),
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: shell({
        host: 'desktop', css, js, navigation, diagrams, nonce,
        csp: "default-src 'none'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      }) });
    } else if ([css, js, navigation].includes(url.pathname)) {
      await route.fulfill({ contentType: url.pathname === css ? 'text/css' : 'text/javascript',
        body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else if (['/fonts/Vazirmatn-Variable.woff2', '/fonts/Dastkhat-Variable.woff2'].includes(url.pathname)) {
      await route.fulfill({ contentType: 'font/woff2', body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.posts.some((m) => m.type === 'ready'));
  await page.evaluate((payload) => window.sendHost(payload), {
    type: 'render', revision: 1, ...settings, checkForUpdates: true, ui: languagePayload('en'), ...render('# Hello\n\nBody text'),
  });
  await page.locator('#content h1').waitFor();
  await page.locator('#content').focus();
  assert.equal(await page.locator('#update-banner').isHidden(), true);

  // Receiving updateAvailable shows banner WITHOUT stealing focus from document.
  await page.evaluate(() => window.sendHost({
    type: 'updateAvailable',
    currentVersion: '0.3.0',
    latestVersion: '0.4.0',
    packageKind: 'linux-deb',
    assetName: 'MdReaderRTL-0.4.0-linux-x64.deb',
  }));
  await page.locator('#update-banner').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'content', 'update banner must not steal focus');
  assert.match(await page.locator('#update-message').textContent(), /0\.4\.0.*0\.3\.0/);
  assert.match(await page.locator('#update-hint').textContent(), /sudo apt install \.\/MdReaderRTL-0\.4\.0-linux-x64\.deb/);

  // Accessible in both light and dark themes.
  for (const theme of ['light', 'dark']) {
    await page.evaluate((payload) => window.sendHost(payload), {
      type: 'settings', ...settings, appearance: theme, checkForUpdates: true, ui: languagePayload('en'),
    });
    await page.locator(`body[data-appearance="${theme}"]`).waitFor();
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(scan.violations.map(({ id }) => id), []);
  }

  // Live language switch updates banner copy cleanly.
  await page.evaluate((payload) => window.sendHost(payload), {
    type: 'settings', ...settings, checkForUpdates: true, ui: languagePayload('fa'),
  });
  await page.locator('html[lang="fa"]').waitFor();
  assert.match(await page.locator('#update-message').textContent(), /0\.4\.0/);

  // Action buttons post exact validated updateAction payloads.
  for (const action of ['open', 'notes', 'later', 'disable', 'dismiss']) {
    await page.locator(`#update-banner button[data-update-action="${action}"]`).click();
    assert.deepEqual(await page.evaluate(() => window.posts.at(-1)), { type: 'updateAction', action, version: '0.4.0' });
  }
  await page.evaluate(() => window.sendHost({ type: 'updateHidden' }));
  assert.equal(await page.locator('#update-banner').isHidden(), true);

  // Settings General checkbox controls checkForUpdates.
  await page.locator('#settings-open').click();
  const checkbox = page.locator('#reader-settings input[data-preference="checkForUpdates"]');
  assert.equal(await checkbox.isChecked(), true);
  await checkbox.uncheck();
  assert.deepEqual(await page.evaluate(() => window.posts.at(-1)), { type: 'setPreferences', value: { checkForUpdates: false } });
  assert.deepEqual(errors, []);
});

test('all native select dropdowns and options maintain WCAG contrast, color-scheme, and keyboard access in Light, Dark, and High Contrast', { timeout: 45_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1020, height: 680 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.posts = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (message) => window.posts.push(message),
      setState: () => {},
      getState: () => ({}),
    });
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: shell({
        host: 'vscode', css, js, navigation, diagrams, nonce,
        csp: "default-src 'none'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      }) });
    } else if ([css, js, navigation].includes(url.pathname)) {
      await route.fulfill({ contentType: url.pathname === css ? 'text/css' : 'text/javascript',
        body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else if (['/fonts/Vazirmatn-Variable.woff2', '/fonts/Dastkhat-Variable.woff2'].includes(url.pathname)) {
      await route.fulfill({ contentType: 'font/woff2', body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(origin);
  await page.waitForFunction(() => window.posts.some((m) => m.type === 'ready'));
  await fillDocument(page, '# Dropdown Contrast\n\nTest content');
  await page.locator('#content h1').waitFor();

  const auditSelects = () => page.evaluate(() => {
    const parseRgb = (cssColor) => {
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(cssColor || '');
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    };
    const lum = ([r, g, b]) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const contrast = (fg, bg) => {
      const a = parseRgb(fg);
      const b = parseRgb(bg);
      if (!a || !b) return 0;
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const selects = Array.from(document.querySelectorAll('select'));
    return {
      rootColorScheme: getComputedStyle(document.documentElement).colorScheme,
      bodyColorScheme: getComputedStyle(document.body).colorScheme,
      count: selects.length,
      items: selects.map((el) => {
        const s = getComputedStyle(el);
        const options = Array.from(el.options).map((opt) => {
          const os = getComputedStyle(opt);
          return {
            value: opt.value,
            selected: opt.selected,
            color: os.color,
            backgroundColor: os.backgroundColor,
            contrast: contrast(os.color, os.backgroundColor),
          };
        });
        return {
          id: el.id || el.dataset.preference,
          colorScheme: s.colorScheme,
          color: s.color,
          backgroundColor: s.backgroundColor,
          contrast: contrast(s.color, s.backgroundColor),
          minOptionContrast: Math.min(...options.map((o) => o.contrast)),
          options,
        };
      }),
    };
  });

  // 1. Dark appearance (even when host VS Code body starts in light theme).
  await page.evaluate(() => document.body.classList.add('vscode-light'));
  await applySettings(page, { appearance: 'dark', ui: languagePayload('en') });
  await page.locator('body[data-appearance="dark"]').waitFor();
  await page.locator('#settings-open').click();
  const darkAudit = await auditSelects();
  assert.equal(darkAudit.count, 7, 'should audit toolbar, files, and all 5 settings selects');
  assert.equal(darkAudit.rootColorScheme, 'dark');
  assert.equal(darkAudit.bodyColorScheme, 'dark');
  for (const item of darkAudit.items) {
    assert.equal(item.colorScheme, 'dark', `${item.id} colorScheme`);
    assert.ok(item.contrast >= 4.5, `${item.id} select contrast ${item.contrast} < 4.5`);
    assert.ok(item.minOptionContrast >= 4.5, `${item.id} option contrast ${item.minOptionContrast} < 4.5`);
  }
  const darkScan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  assert.deepEqual(darkScan.violations.map(({ id }) => id), []);

  // Keyboard navigation works natively on the select control (ArrowUp/ArrowDown).
  const settingsAppearance = page.locator('#reader-settings select[data-preference="appearance"]');
  await settingsAppearance.focus();
  await settingsAppearance.press('ArrowUp');
  assert.equal(await settingsAppearance.inputValue(), 'light');
  await settingsAppearance.press('ArrowDown');
  assert.equal(await settingsAppearance.inputValue(), 'dark');
  await page.locator('#settings-close').click();

  // 2. Light appearance + RTL Persian labels remain readable.
  await applySettings(page, { appearance: 'light', ui: languagePayload('fa') });
  await page.locator('body[data-appearance="light"]').waitFor();
  const lightAudit = await auditSelects();
  assert.equal(lightAudit.rootColorScheme, 'light');
  for (const item of lightAudit.items) {
    assert.equal(item.colorScheme, 'light', `${item.id} light colorScheme`);
    assert.ok(item.contrast >= 4.5, `${item.id} light select contrast`);
    assert.ok(item.minOptionContrast >= 4.5, `${item.id} light option contrast`);
  }

  // 3. High Contrast Dark keeps dark color-scheme and full contrast.
  await page.evaluate(() => {
    document.body.classList.remove('vscode-light');
    document.body.classList.add('vscode-high-contrast');
    document.body.style.setProperty('--vscode-editor-background', 'rgb(0, 0, 0)');
    document.body.style.setProperty('--vscode-editor-foreground', 'rgb(255, 255, 255)');
    document.body.style.setProperty('--vscode-dropdown-background', 'rgb(0, 0, 0)');
    document.body.style.setProperty('--vscode-dropdown-foreground', 'rgb(255, 255, 255)');
    document.body.style.setProperty('--vscode-dropdown-listBackground', 'rgb(0, 0, 0)');
    document.body.style.setProperty('--vscode-list-activeSelectionBackground', 'rgb(0, 95, 184)');
    document.body.style.setProperty('--vscode-list-activeSelectionForeground', 'rgb(255, 255, 255)');
  });
  await applySettings(page, { appearance: 'auto', ui: languagePayload('en') });
  const hcAudit = await auditSelects();
  assert.equal(hcAudit.rootColorScheme, 'dark');
  for (const item of hcAudit.items) {
    assert.ok(item.contrast >= 7, `${item.id} HC contrast`);
    assert.ok(item.minOptionContrast >= 4.5, `${item.id} HC option contrast`);
  }
  assert.deepEqual(errors, []);
});

test('Files breadcrumb provides spacing, subtle separators, safe wrapping, and LTR paths in RTL/LTR and Light/Dark', { timeout: 45_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 960, height: 640 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.posts = [];
    window.acquireVsCodeApi = () => ({
      postMessage: (message) => window.posts.push(message),
      setState: () => {},
      getState: () => ({}),
    });
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: shell({
        host: 'vscode', css, js, navigation, diagrams, nonce,
        csp: "default-src 'none'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      }) });
    } else if ([css, js, navigation].includes(url.pathname)) {
      await route.fulfill({ contentType: url.pathname === css ? 'text/css' : 'text/javascript',
        body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else if (['/fonts/Vazirmatn-Variable.woff2', '/fonts/Dastkhat-Variable.woff2'].includes(url.pathname)) {
      await route.fulfill({ contentType: 'font/woff2', body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else {
      await route.fulfill({ status: 404 });
    }
  });

  await page.goto(origin);
  await page.waitForFunction(() => window.posts.some((m) => m.type === 'ready'));
  const fileContext = { sessionId: '8599b350-1296-4d15-ade3-a3033027ab23', generation: 1, fileNavigationOpen: false };
  await fillDocument(page, '# Breadcrumb check\n\nBody');
  await applySettings(page, { ...readerSettings({ fileNavigation: 'linked', appearance: 'light' }), ui: languagePayload('en'), fileContext });
  await page.locator('#files-toggle').click();
  await page.waitForFunction(() => window.posts.at(-1)?.type === 'fileTree');

  const pushTree = async (crumbs) => {
    const lastReq = await page.evaluate(() => window.posts.findLast((m) => m.type === 'fileTree'));
    await page.evaluate(({ req, segments }) => window.postMessage({
      type: 'fileTree',
      request: req.request,
      sessionId: req.sessionId || '8599b350-1296-4d15-ade3-a3033027ab23',
      generation: req.generation ?? 1,
      crumbs: segments,
      breadcrumb: segments.join(' / '),
      back: false,
      forward: false,
      root: { id: '1', label: segments.at(-1), active: true, children: [] },
    }), { req: lastReq, segments: crumbs });
  };

  // 1. One-level directory (Linked mode): clear gap and subtle aria-hidden separator between segments.
  await pushTree(['docs', 'README.md']);
  await page.locator('#files-breadcrumb [aria-current="page"]').waitFor();
  const oneLevel = await page.evaluate(() => {
    const crumb = document.getElementById('files-breadcrumb');
    const style = getComputedStyle(crumb);
    const ancestor = crumb.querySelector('button[data-depth="0"]');
    const sep = crumb.querySelector('.breadcrumb-sep');
    const current = crumb.querySelector('[aria-current="page"]');
    const aRect = ancestor.getBoundingClientRect();
    const sRect = sep.getBoundingClientRect();
    const cRect = current.getBoundingClientRect();
    return {
      dir: crumb.getAttribute('dir'),
      display: style.display,
      columnGap: parseFloat(style.columnGap),
      rowGap: parseFloat(style.rowGap),
      paddingTop: parseFloat(style.paddingTop),
      marginTop: parseFloat(style.marginTop),
      sepHidden: sep?.getAttribute('aria-hidden'),
      ancestorToSepGap: sRect.left - aRect.right,
      sepToCurrentGap: cRect.left - sRect.right,
      sameRow: Math.abs(cRect.top - sRect.top) < 12,
      overflow: crumb.scrollWidth > crumb.clientWidth + 1,
    };
  });
  assert.equal(oneLevel.dir, 'ltr');
  assert.equal(oneLevel.display, 'flex');
  assert.ok(oneLevel.columnGap >= 4, 'breadcrumb must have horizontal segment gap');
  assert.ok(oneLevel.rowGap >= 4, 'breadcrumb must have vertical row gap');
  assert.ok(oneLevel.paddingTop >= 4, 'breadcrumb must have vertical padding');
  assert.ok(oneLevel.marginTop >= 4, 'breadcrumb must have spacing from controls');
  assert.equal(oneLevel.sepHidden, 'true');
  assert.equal(oneLevel.sameRow, true, 'short one-level breadcrumb should sit on one row');
  assert.ok(oneLevel.ancestorToSepGap >= 4, 'clear space between ancestor and separator');
  assert.ok(oneLevel.sepToCurrentGap >= 4, 'clear space between separator and current file');
  assert.equal(oneLevel.overflow, false);

  // Also verify Issue #43 repro path wraps or spaces cleanly without overflow or overlap.
  await pushTree(['rust-xray-core', 'README.md']);
  const reproCheck = await page.evaluate(() => {
    const crumb = document.getElementById('files-breadcrumb');
    const sRect = crumb.querySelector('.breadcrumb-sep').getBoundingClientRect();
    const cRect = crumb.querySelector('[aria-current="page"]').getBoundingClientRect();
    const separated = (cRect.left - sRect.right >= 4) || (cRect.top - sRect.bottom >= 3);
    return { separated, overflow: crumb.scrollWidth > crumb.clientWidth + 1 };
  });
  assert.equal(reproCheck.separated, true, 'repro path segments must never touch or overlap');
  assert.equal(reproCheck.overflow, false);

  // Clicking ancestor in linked mode requests switching to folder mode.
  await page.locator('#files-breadcrumb button[data-depth="0"]').click();
  assert.deepEqual(await page.evaluate(() => window.posts.at(-1)), { type: 'setPreferences', value: { fileNavigation: 'folder' } });

  // 2. Folder mode with deep path + very long names wraps safely in narrow sidebar without horizontal overflow.
  await applySettings(page, { ...readerSettings({ fileNavigation: 'folder', appearance: 'dark' }), ui: languagePayload('fa'), fileContext });
  await page.locator('html[lang="fa"][dir="rtl"]').waitFor();
  await page.waitForFunction(() => window.posts.at(-1)?.type === 'fileTree');
  await pushTree([
    'very-long-workspace-root-directory-name',
    'packages',
    'extremely-long-intermediate-subdirectory-segment',
    'comprehensive-technical-architecture-documentation-guide.md',
  ]);
  const deepCheck = await page.evaluate(() => {
    const crumb = document.getElementById('files-breadcrumb');
    const sidebar = document.getElementById('outline');
    return {
      dir: crumb.getAttribute('dir'),
      seps: crumb.querySelectorAll('.breadcrumb-sep[aria-hidden="true"]').length,
      ancestors: crumb.querySelectorAll('button[data-depth]').length,
      crumbOverflow: crumb.scrollWidth > crumb.clientWidth + 1,
      sidebarOverflow: sidebar.scrollWidth > sidebar.clientWidth + 1,
    };
  });
  assert.equal(deepCheck.dir, 'ltr', 'filesystem breadcrumb stays LTR inside RTL UI');
  assert.equal(deepCheck.seps, 3);
  assert.equal(deepCheck.ancestors, 3);
  assert.equal(deepCheck.crumbOverflow, false, 'deep/long breadcrumb must wrap without horizontal overflow');
  assert.equal(deepCheck.sidebarOverflow, false, 'sidebar must not overflow horizontally');

  // Ancestor click in folder mode sends locate action.
  await page.locator('#files-breadcrumb button[data-depth="1"]').click();
  const locateMsg = await page.evaluate(() => window.posts.at(-1));
  assert.equal(locateMsg.type, 'fileTree');
  assert.equal(locateMsg.action, 'locate');
  assert.equal(locateMsg.id, '1');

  // Accessibility in Dark + Light themes.
  for (const theme of ['dark', 'light']) {
    await applySettings(page, { ...readerSettings({ fileNavigation: 'folder', appearance: theme }), ui: languagePayload('en'), fileContext });
    await page.locator(`body[data-appearance="${theme}"]`).waitFor();
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(scan.violations.map(({ id }) => id), []);
  }
  assert.deepEqual(errors, []);
});

test('temporary zoom percentage indicator tracks host fontSize, restarts timer, avoids layout shift and focus theft', { timeout: 45_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1000, height: 640 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.posts = [];
    window.MdReaderHost = {
      isDesktop: true,
      postMessage: (message) => window.posts.push(message),
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      await route.fulfill({ contentType: 'text/html; charset=utf-8', body: shell({
        host: 'desktop', css, js, navigation, diagrams, nonce,
        csp: "default-src 'none'; script-src 'nonce-" + nonce + "' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
      }) });
    } else if ([css, js, navigation].includes(url.pathname)) {
      await route.fulfill({ contentType: url.pathname === css ? 'text/css' : 'text/javascript',
        body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else if (['/fonts/Vazirmatn-Variable.woff2', '/fonts/Dastkhat-Variable.woff2'].includes(url.pathname)) {
      await route.fulfill({ contentType: 'font/woff2', body: await fs.readFile(path.join(media, url.pathname.slice(1))) });
    } else {
      await route.fulfill({ status: 404 });
    }
  });

  await page.goto(origin);
  await page.waitForFunction(() => window.posts.some((m) => m.type === 'ready'));
  const sendSettings = (fontSize, extra = {}) => page.evaluate((payload) => window.sendHost(payload), {
    type: 'settings', ...settings, fontSize, ui: languagePayload('en'), ...extra,
  });

  // Initial load (17px) must NOT show the zoom indicator.
  await page.evaluate((payload) => window.sendHost(payload), {
    type: 'render', revision: 1, ...settings, fontSize: 17, ui: languagePayload('en'), ...render('# Zoom Test\n\nParagraph text.'),
  });
  await page.locator('#content h1').waitFor();
  const indicator = page.locator('#zoom-indicator');
  assert.equal(await indicator.isHidden(), true, 'indicator must stay hidden on initial render');
  assert.equal(await indicator.getAttribute('role'), 'status');
  assert.equal(await indicator.getAttribute('aria-live'), 'polite');
  assert.equal(await indicator.getAttribute('aria-atomic'), 'true');

  // Host authority: clicking A+ before host replies must NOT preemptively display an unconfirmed zoom percentage.
  await page.locator('#fontUp').click();
  assert.deepEqual(await page.evaluate(() => window.posts.at(-1)), { type: 'setFontSize', value: 18 });
  assert.equal(await indicator.isHidden(), true, 'indicator must wait for authoritative host settings');

  // Focus document and record layout rect before zoom indicator appears.
  await page.locator('#content').focus();
  const rectBefore = await page.locator('#content').boundingBox();

  // Verify exact percentage table across min/default/intermediate/max sizes.
  for (const [size, expected] of [
    [18, '106%'],
    [20, '118%'],
    [24, '141%'],
    [32, '188%'],
    [17, '100%'],
    [16, '94%'],
    [12, '71%'],
  ]) {
    await sendSettings(size);
    await indicator.waitFor({ state: 'visible' });
    assert.equal(await indicator.textContent(), expected, `${size}px should display ${expected}`);
  }
  assert.equal(await page.evaluate(() => document.activeElement.id), 'content', 'indicator must not steal focus');
  const rectDuring = await page.locator('#content').boundingBox();
  assert.equal(rectDuring.x, rectBefore.x, 'no horizontal layout shift');
  assert.equal(rectDuring.y, rectBefore.y, 'no vertical layout shift');

  // Accessibility scan while visible in both light and dark.
  for (const theme of ['light', 'dark']) {
    await sendSettings(theme === 'light' ? 18 : 19, { appearance: theme });
    await indicator.waitFor({ state: 'visible' });
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(scan.violations.map(({ id }) => id), []);
  }

  // Localized numeric formatting for Persian.
  await sendSettings(18, { ui: languagePayload('fa') });
  await page.locator('html[lang="fa"]').waitFor();
  assert.equal(await indicator.textContent(), new Intl.NumberFormat('fa', { style: 'percent' }).format(1.06));
  await sendSettings(17, { ui: languagePayload('en') });
  await page.locator('html[lang="en"]').waitFor();

  // Rapid repeated actions restart the hide timer; indicator hides after ~2500ms from the LAST action.
  await sendSettings(18);
  await indicator.waitFor({ state: 'visible' });
  await page.waitForTimeout(1400);
  assert.equal(await indicator.isVisible(), true);
  await sendSettings(20);
  assert.equal(await indicator.textContent(), '118%');
  await page.waitForTimeout(1400);
  assert.equal(await indicator.isVisible(), true, 'second zoom action must restart the 2.5s hide timer');
  await indicator.waitFor({ state: 'hidden', timeout: 2500 });
  assert.deepEqual(errors, []);
});
