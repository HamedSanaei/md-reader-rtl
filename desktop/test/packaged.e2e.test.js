'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');

const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const { _electron: electron } = require(path.join(repoRoot, 'node_modules', '@playwright/test'));

const packagedExe = process.env.MD_READER_DESKTOP_EXE ||
  path.join(desktopRoot, 'release', 'win-unpacked', 'Md Reader RTL.exe');
const nsisInstaller = path.join(desktopRoot, 'release', `MdReaderRTL-${require('../package.json').version}-win-x64-setup.exe`);

async function launchPackaged(args, userDataDir) {
  assert.ok(fs.existsSync(packagedExe), `Packaged desktop executable not found: ${packagedExe}`);
  const t0 = performance.now();
  const app = await electron.launch({
    executablePath: packagedExe,
    args: [`--user-data-dir=${userDataDir}`, ...args],
    env: { ...process.env, MD_READER_DISABLE_UPDATE_CHECK: process.env.MD_READER_DISABLE_UPDATE_CHECK ?? '1' },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, launchStart: t0 };
}

test('manual update status stays in the invoking window with automatic checks disabled', { timeout: 45_000 }, async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-update-windows-'));
  fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'en', checkForUpdates: false }));
  const { app, page: first } = await launchPackaged([], profile);
  try {
    await first.locator('#empty-state').waitFor();
    const [second] = await Promise.all([
      app.waitForEvent('window'),
      app.evaluate(({ Menu }) => {
        Menu.getApplicationMenu().items[0].submenu.items.find((item) => item.label === 'New Window').click();
      }),
    ]);
    await second.locator('#empty-state').waitFor();
    const win = await app.browserWindow(second);
    await win.evaluate((window) => window.focus());
    await second.waitForFunction(() => document.hasFocus());
    const initialStatus = await first.locator('#reader-status').textContent();
    await app.evaluate(({ app, BrowserWindow, Menu }) => {
      globalThis.fetch = async () => Response.json({ tag_name: 'v' + app.getVersion() });
      const help = Menu.getApplicationMenu().items.find((item) => item.label.replace('&', '') === 'Help');
      help.submenu.items.find((item) => item.label === 'Check for Updates').click({}, BrowserWindow.getFocusedWindow());
    });
    await second.locator('#reader-status').filter({ hasText: 'is up to date' }).waitFor();
    assert.equal(await first.locator('#reader-status').textContent(), initialStatus);
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('packaged editor previews drafts, guards navigation, and protects an external write', { timeout: 65_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-edit-e2e-'));
  const file = path.join(tmp, 'start.md');
  const other = path.join(tmp, 'other.md');
  const copy = path.join(tmp, 'copy.md');
  const collision = path.join(tmp, 'already-created.md');
  const original = '\uFEFF# Original\r\n\r\n[Next](other.md)\r\n';
  fs.writeFileSync(file, original);
  fs.writeFileSync(other, '# Other\n\n[Copy](copy.md)\n');
  let app;
  try {
    const launched = await launchPackaged([file], path.join(tmp, 'profile'));
    app = launched.app;
    const { page } = launched;
    await page.locator('#content h1').waitFor();
    await app.evaluate(({ dialog }, destination) => {
      globalThis.editorPromptCount = 0;
      globalThis.editorPromptAnswer = 2;
      dialog.showMessageBox = async () => {
        globalThis.editorPromptCount++;
        return { response: globalThis.editorPromptAnswer };
      };
      globalThis.editorSaveDestination = destination;
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: globalThis.editorSaveDestination });
    }, collision);
    await page.locator('#edit').click();
    const editor = page.locator('#markdown-source');
    await editor.waitFor();
    await editor.fill('# Draft\n\n[Next](other.md)\n');
    await page.getByRole('button', { name: 'Live preview', exact: true }).click();
    await page.locator('#content h1', { hasText: 'Draft' }).waitFor();
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    await page.locator('#content a', { hasText: 'Next' }).click();
    await app.evaluate(async () => {
      for (let i = 0; i < 100 && globalThis.editorPromptCount === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      if (globalThis.editorPromptCount !== 1) throw new Error('Missing dirty-navigation prompt');
    });
    await page.locator('#editor-pane:not([inert])').waitFor();
    assert.match(await editor.inputValue(), /Draft/);
    await editor.press('Control+s');
    await page.getByText('Markdown saved.', { exact: true }).waitFor();
    assert.equal(fs.readFileSync(file, 'utf8'), original.replace('Original', 'Draft'));

    await editor.fill('# Unsaved\n\n[Next](other.md)\n');
    await page.locator('#content h1', { hasText: 'Unsaved' }).waitFor();
    fs.writeFileSync(file, '# External\n');
    await page.getByText('The file changed on disk. Save a copy to keep your draft.', { exact: true }).waitFor();
    fs.writeFileSync(collision, 'another process created this file');
    await page.getByRole('button', { name: 'Save As', exact: true }).click();
    await page.getByText('That file already exists. Choose a new filename to save the draft.', { exact: true }).waitFor();
    assert.match(await editor.inputValue(), /Unsaved/);
    assert.equal(fs.readFileSync(collision, 'utf8'), 'another process created this file');
    await app.evaluate((_electron, destination) => { globalThis.editorSaveDestination = destination; }, copy);
    await page.getByRole('button', { name: 'Save As', exact: true }).click();
    await page.locator('#content h1', { hasText: 'Unsaved' }).waitFor();
    await page.waitForFunction(() => document.querySelector('#editor-pane').hidden);
    assert.equal(fs.readFileSync(file, 'utf8'), '# External\n');
    assert.equal(fs.readFileSync(copy, 'utf8'), original.replace('Original', 'Unsaved'));

    for (const [answer, title] of [[0, 'Saved before navigation'], [1, 'Discarded before navigation']]) {
      await app.evaluate((_electron, response) => { globalThis.editorPromptAnswer = response; }, answer);
      await page.locator('#edit').click();
      await editor.fill(`# ${title}\n\n[Next](other.md)\n`);
      await page.getByRole('button', { name: 'Live preview', exact: true }).click();
      await page.locator('#content h1', { hasText: title }).waitFor();
      await page.locator('#content a', { hasText: 'Next' }).click();
      await page.locator('#content h1', { hasText: 'Other' }).waitFor();
      assert.equal(fs.readFileSync(copy, 'utf8'), original.replace('Original', 'Saved before navigation'));
      await page.locator('#content a', { hasText: 'Copy' }).click();
      await page.locator('#content h1', { hasText: 'Saved before navigation' }).waitFor();
    }
  } finally {
    await app?.evaluate(() => { globalThis.editorPromptAnswer = 1; }).catch(() => {});
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('same-document refresh keeps the draft when its approved directory is redirected', { timeout: 35_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-refresh-e2e-'));
  const original = path.join(tmp, 'original');
  const moved = path.join(tmp, 'moved');
  const other = path.join(tmp, 'other');
  const file = path.join(original, 'doc.md');
  fs.mkdirSync(original);
  fs.mkdirSync(other);
  fs.writeFileSync(file, '# Approved\n');
  fs.writeFileSync(path.join(other, 'doc.md'), '# Redirected\n');
  let app;
  try {
    const launched = await launchPackaged([file], path.join(tmp, 'profile'));
    app = launched.app;
    const { page } = launched;
    await page.locator('#content h1', { hasText: 'Approved' }).waitFor();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 });
    });
    await page.locator('#edit').click();
    await page.locator('#markdown-source').fill('# Retained draft\n');
    await page.getByRole('button', { name: 'Live preview', exact: true }).click();
    await page.locator('#content h1', { hasText: 'Retained draft' }).waitFor();
    fs.renameSync(original, moved);
    fs.symlinkSync(other, original, process.platform === 'win32' ? 'junction' : 'dir');
    await page.evaluate(() => window.MdReaderHost.postMessage({ type: 'ready' }));
    await page.getByRole('button', { name: 'Right-to-left text direction' }).click();
    await page.getByText('The file changed on disk. Save a copy to keep your draft.', { exact: true }).waitFor({ timeout: 3500 });
    assert.match(await page.locator('#markdown-source').inputValue(), /Retained draft/);
    assert.equal(await page.locator('#content h1').textContent(), 'Retained draft');
    assert.equal(fs.readFileSync(path.join(other, 'doc.md'), 'utf8'), '# Redirected\n');
  } finally {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('packaged Windows app launches empty state, enforces strict security sandbox, and renders full bilingual Markdown offline', { timeout: 120_000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-desktop-e2e-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const userData = path.join(tmp, 'user-data');
  const docsDir = path.join(tmp, 'پوشه آزمایشی با فاصله');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(docsDir, { recursive: true });

  const pixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
  const assetsSubDir = path.join(docsDir, 'assets');
  fs.mkdirSync(assetsSubDir, { recursive: true });
  const imageName = 'assets/تصویر نمونه.png';
  fs.writeFileSync(path.join(docsDir, imageName), pixelPng);

  const mainMd = path.join(docsDir, 'راهنمای استقرار ۱.md');
  const linkedMd = path.join(docsDir, 'صفحه دوم.md');
  const preview = fs.readFileSync(path.join(repoRoot, 'test', 'fixtures', 'preview.md'), 'utf8');
  const fullMarkdown = [
    preview,
    '',
    '## نمودار Issue 22',
    '```mermaid',
    '%%{init: {"theme":"base","flowchart":{"curve":"linear","nodeSpacing":44,"rankSpacing":48}}}%%',
    'flowchart TD',
    '    A[Application] --> B[Database]',
    '    classDef app fill:#dbeafe,stroke:#2563eb,color:#172554',
    '    classDef db fill:#dcfce7,stroke:#16a34a,color:#14532d',
    '    class A app',
    '    class B db',
    '```',
    '',
    '## نمودار با تنظیمات ناامن',
    '```mermaid',
    '%%{init: {"theme":"forest","securityLevel":"loose","themeCSS":"body{background:red}"}}%%',
    'flowchart LR',
    '    A["سرویس"] --> B["خروجی"]',
    '```',
    '',
    '## نمودار مخرب',
    '```mermaid',
    '%%{init: {"__proto__":{"polluted":true}}}%%',
    'flowchart TD',
    '    X[Blocked] --> Y[Safe]',
    '```',
    '',
    `![تصویر محلی](<${imageName}>)`,
    '![تصویر بیرونی](https://example.invalid/blocked.png)',
    `[رفتن به بخش هدف](<${path.basename(linkedMd)}#هدف>)`,
  ].join('\n');
  fs.writeFileSync(mainMd, fullMarkdown, 'utf8');
  fs.writeFileSync(linkedMd, '# سند دوم\n\n' + 'متن آزمایشی\n\n'.repeat(25) + '## هدف\n\nبخش نهایی\n', 'utf8');

  // 1. Empty state launch + security surface verification
  const emptyRun = await launchPackaged([], userData);
  let emptyStartupMs;
  try {
    await emptyRun.page.locator('#empty-state').waitFor({ state: 'visible', timeout: 15_000 });
    emptyStartupMs = performance.now() - emptyRun.launchStart;
    assert.equal(await emptyRun.page.locator('#copy').isDisabled(), true);
    assert.equal(await emptyRun.page.locator('#print').isDisabled(), true);
    assert.equal(await emptyRun.page.locator('#save-pdf').isDisabled(), true);

    // Verify sandboxed preload surface and absence of Node/Electron globals.
    const surface = await emptyRun.page.evaluate(() => ({
      hasRequire: typeof window.require !== 'undefined',
      hasProcess: typeof window.process !== 'undefined',
      hasModule: typeof window.module !== 'undefined',
      hostKeys: Object.keys(window.MdReaderHost || {}).sort(),
      isFrozen: Object.isFrozen(window.MdReaderHost),
      origin: window.location.origin,
    }));
    assert.equal(surface.hasRequire, false);
    assert.equal(surface.hasProcess, false);
    assert.equal(surface.hasModule, false);
    assert.equal(surface.isFrozen, true);
    assert.equal(surface.origin, 'mdreader://app');
    assert.deepEqual(surface.hostKeys, ['getState', 'isDesktop', 'onMessage', 'openDroppedFile', 'postMessage', 'setState']);

    // Verify traversal, arbitrary filesystem, and remote network requests are blocked.
    const blockedProbes = await emptyRun.page.evaluate(async () => {
      const check = async (url) => {
        try {
          const res = await fetch(url);
          return res.status;
        } catch {
          return 'blocked';
        }
      };
      return {
        traversal: await check('mdreader://app/../package.json'),
        mainBundle: await check('mdreader://app/dist/main.js'),
        docGuess: await check('mdreader://doc/1/0123456789abcdef01234567'),
        fileUrl: await check('file:///C:/Windows/win.ini'),
        remoteUrl: await check('https://example.invalid/script.js'),
      };
    });
    for (const [name, status] of Object.entries(blockedProbes)) {
      assert.ok(status === 'blocked' || status === 404, `Expected ${name} to be blocked/404, got ${status}`);
    }

    // Open file via File Picker (mocking native OS dialog inside Playwright main-process evaluator).
    await emptyRun.app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, mainMd);
    await emptyRun.page.locator('#empty-open').click();
    await emptyRun.page.locator('#content h1').filter({ hasText: 'راهنمای استقرار' }).waitFor({ state: 'visible', timeout: 20_000 });
  } finally {
    await emptyRun.app.close();
  }

  // 2. CLI launch with Persian path & spaces + full feature verification
  const docRun = await launchPackaged([mainMd], userData);
  let docStartupMs;
  let memoryMetrics;
  try {
    const pageErrors = [];
    docRun.page.on('pageerror', (err) => pageErrors.push(err.message));

    await docRun.page.locator('#content h1').filter({ hasText: 'راهنمای استقرار' }).waitFor({ state: 'visible', timeout: 20_000 });
    docStartupMs = performance.now() - docRun.launchStart;
    assert.equal(await docRun.page.locator('#content').getAttribute('dir'), 'rtl');

    const view = docRun.page;
    await view.locator('#files-toggle').click();
    await view.locator('#files-list button[data-action="open"]').filter({ hasText: 'رفتن به بخش هدف' }).click();
    await view.locator('#content h1').filter({ hasText: 'سند دوم' }).waitFor();
    await view.locator('#files-list [aria-current="page"]').waitFor();
    await view.locator('#files-back').click();
    await view.locator('#content h1').filter({ hasText: 'راهنمای استقرار' }).waitFor();
    await view.locator('#files-panel [data-preference="fileNavigation"]').selectOption('folder');
    await view.locator('#files-list button[data-action="open"]').filter({ hasText: 'صفحه دوم.md' }).waitFor();
    await view.locator('#files-panel [data-preference="fileNavigation"]').selectOption('linked');
    await view.locator('#files-toggle').click();
    await view.locator('#settings-open').click();
    const preferences = view.locator('#reader-settings');
    await preferences.locator('[data-preference="language"]').selectOption('ar');
    await view.locator('html[lang="ar"][dir="rtl"]').waitFor();
    await preferences.locator('[data-preference="widthMode"]').selectOption('percentage');
    await preferences.locator('input[type="number"][data-preference="widthPercent"]').fill('70');
    await preferences.locator('input[type="number"][data-preference="widthPercent"]').press('Tab');
    await view.waitForFunction(() => document.body.style.getPropertyValue('--document-width') === '70%');
    await preferences.locator('[data-preference="fontPreset"]').selectOption('dastkhat');
    await view.waitForFunction(() => document.body.style.getPropertyValue('--prose-font') === 'Dastkhat');
    await view.evaluate(() => document.fonts.load('17px Dastkhat'));
    let prefs = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
    assert.equal(prefs.widthPercent, 70);
    assert.equal(prefs.fontPreset, 'dastkhat');
    assert.equal(prefs.language, 'ar');
    await preferences.locator('[data-reset="typography"]').click();
    await preferences.locator('[data-reset="layout"]').click();
    await preferences.locator('[data-reset="language"]').click();
    await view.locator('html[lang="en"]').waitFor();
    await preferences.locator('#settings-close').click();

    // Local image loads, remote image falls back safely.
    assert.ok(await docRun.page.getByAltText('تصویر محلی').evaluate((img) => img.decode().then(() => img.naturalWidth > 0)));
    assert.ok(await docRun.page.getByRole('img', { name: /تصویر بیرونی/ }).isVisible());

    // KaTeX math renders offline.
    assert.ok(await docRun.page.locator('.katex').first().isVisible());

    // Scroll all 4 Mermaid figures into view and verify issue #22, mixed warning, and malicious fail-closed.
    const figures = docRun.page.locator('figure.diagram');
    assert.equal(await figures.count(), 4);
    for (let i = 0; i < 4; i++) await figures.nth(i).scrollIntoViewIfNeeded();
    await figures.nth(0).locator('.diagram-image').waitFor({ state: 'visible', timeout: 30_000 });
    await figures.nth(1).locator('.diagram-image').waitFor({ state: 'visible', timeout: 30_000 });
    await figures.nth(2).locator('.diagram-image').waitFor({ state: 'visible', timeout: 30_000 });
    await figures.nth(2).locator('.diagram-warning').waitFor({ state: 'visible' });
    assert.match(await figures.nth(2).locator('.diagram-warning').innerText(), /securityLevel/);
    await figures.nth(3).locator('.diagram-feedback').waitFor({ state: 'visible' });
    assert.match(await figures.nth(3).locator('.diagram-feedback').innerText(), /forbidden property/i);
    assert.equal(await figures.nth(3).locator('.diagram-image').count(), 0);

    // Outline and multilingual search
    await docRun.page.getByRole('button', { name: 'Outline', exact: true }).click();
    await docRun.page.getByRole('navigation', { name: 'Document outline' }).getByText('جریان درخواست').click();
    await docRun.page.getByRole('button', { name: 'Close outline' }).click();

    await docRun.page.getByRole('button', { name: 'Find', exact: true }).click();
    await docRun.page.getByRole('searchbox').fill('درخواست');
    await docRun.page.waitForFunction(() => /\d/.test(document.getElementById('search-count').textContent));
    await docRun.page.getByRole('button', { name: 'Close search' }).click();

    // Copy code -> clipboard check in main process
    await docRun.page.locator('button.copy-code').first().click();
    await docRun.page.waitForFunction(() => /Code copied/.test(document.getElementById('reader-status').textContent));
    const copiedCode = await docRun.app.evaluate(({ clipboard }) => clipboard.readText());
    assert.match(copiedCode, /npm ci/);

    // Copy formatted content
    await docRun.page.locator('#copy').click();
    await docRun.page.waitForFunction(() => /Copied with formatting/.test(document.getElementById('reader-status').textContent));

    // SVG export via Save SVG link (will-download validated by isDiagramImage)
    const svgOut = path.join(tmp, 'exported-diagram.svg');
    await docRun.app.evaluate(({ session }, target) => {
      session.defaultSession.once('will-download', (_event, item) => {
        item.setSavePath(target);
      });
    }, svgOut);
    await figures.nth(1).locator('.diagram-export').click();
    await docRun.page.waitForFunction(() => /Saved SVG diagram/.test(document.getElementById('reader-status').textContent), { timeout: 15_000 });
    const savedSvg = fs.readFileSync(svgOut, 'utf8');
    assert.match(savedSvg, /^<svg\b[\s\S]*<\/svg>$/);
    assert.match(savedSvg, /Application/);

    // Live reload when the file changes externally on disk
    fs.writeFileSync(mainMd, '# زنده در دسکتاپ\n\n' + fullMarkdown, 'utf8');
    await docRun.page.locator('#content h1').filter({ hasText: 'زنده در دسکتاپ' }).waitFor({ state: 'visible', timeout: 10_000 });
    fs.writeFileSync(mainMd, fullMarkdown, 'utf8');
    await docRun.page.locator('#content h1').filter({ hasText: 'زنده در دسکتاپ' }).waitFor({ state: 'detached', timeout: 10_000 });

    // Derive the live reader's actual mdreader://doc/<windowId>/ prefix before Revision B so the PDF
    // fixture verifies literal prose/code containing that prefix is never rewritten to print-doc.
    const liveImgSrcBeforeRevB = await docRun.page.getByAltText('تصویر محلی').getAttribute('src');
    assert.match(liveImgSrcBeforeRevB, /^mdreader:\/\/doc\/\d+\/[a-f0-9]{24}$/);
    const literalDocPrefix = liveImgSrcBeforeRevB.slice(0, liveImgSrcBeforeRevB.lastIndexOf('/') + 1);
    const literalParagraphText = `مثال آدرس محلی: ${literalDocPrefix}0123456789abcdef01234567`;
    const literalCodeText = `const exampleUrl = "${literalDocPrefix}0123456789abcdef01234567";`;

    // Save PDF revision-race check: hold mocked Save dialog open while the document changes from A -> B
    // (reordered diagrams + updated heading + literal doc URL in prose/code + local image), verify NO
    // stale/mixed PDF is written, then retry and verify the exported PDF reflects Revision B accurately.
    const stalePdfOut = path.join(tmp, 'stale-should-not-exist.pdf');
    const pdfOut = path.join(tmp, 'exported.pdf');
    await docRun.app.evaluate(({ dialog }, target) => {
      globalThis.__releaseSaveDialog = null;
      dialog.showSaveDialog = () => new Promise((resolve) => {
        globalThis.__releaseSaveDialog = () => resolve({ canceled: false, filePath: target });
      });
    }, stalePdfOut);
    await docRun.page.locator('#save-pdf').click();
    await docRun.app.evaluate(() => new Promise((resolve) => {
      const wait = () => globalThis.__releaseSaveDialog ? resolve(true) : setTimeout(wait, 20);
      wait();
    }));

    // Mutate document on disk to Revision B with reordered diagrams and literal doc URL prefix while dialog is open.
    const revBMarkdown = [
      '# نسخه دوم سند پی‌دی‌اف',
      '',
      'UNIQUE_REV_B_TOKEN_98765',
      '',
      literalParagraphText,
      '',
      '```js',
      literalCodeText,
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '    B1[SecondFirst] --> B2[Done]',
      '```',
      '',
      `![تصویر محلی](<${imageName}>)`,
      '[لینک بیرونی](https://example.invalid/)',
    ].join('\n');
    fs.writeFileSync(mainMd, revBMarkdown, 'utf8');
    await docRun.page.locator('#content h1').filter({ hasText: 'نسخه دوم سند پی‌دی‌اف' }).waitFor({ state: 'visible', timeout: 15_000 });
    await docRun.page.locator('figure.diagram .diagram-image').first().waitFor({ state: 'visible', timeout: 25_000 });

    // Release the pending dialog from Revision A -> must cancel without writing stalePdfOut.
    await docRun.app.evaluate(() => globalThis.__releaseSaveDialog());
    await docRun.page.waitForFunction(() => /Document changed, try again/.test(document.getElementById('reader-status').textContent), { timeout: 10_000 });
    assert.equal(fs.existsSync(stalePdfOut), false, 'stale export must never write a mixed-revision PDF');

    // Canceled Save dialog leaves app responsive and writes nothing.
    const canceledPdf = path.join(tmp, 'canceled.pdf');
    await docRun.app.evaluate(({ dialog }) => {
      dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' });
    });
    await docRun.page.locator('#save-pdf').click();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(fs.existsSync(canceledPdf), false);

    // Retry Save PDF on Revision B -> capture the hidden print BrowserWindow DOM before printToPDF
    // and assert literal prose/code stay byte-for-byte unchanged while only the real <img> uses print-doc.
    await docRun.app.evaluate(({ app, dialog }, target) => {
      globalThis.__capturedPrintDom = null;
      app.once('browser-window-created', (_event, win) => {
        const origPrintToPdf = win.webContents.printToPDF.bind(win.webContents);
        win.webContents.printToPDF = async (opts) => {
          globalThis.__capturedPrintDom = await win.webContents.executeJavaScript(`(() => ({
            text: document.getElementById('content')?.innerText || '',
            paragraphs: [...document.querySelectorAll('#content p')].map((el) => el.textContent),
            codeBlocks: [...document.querySelectorAll('#content pre code')].map((el) => el.textContent.trim()),
            dir: document.getElementById('content')?.getAttribute('dir'),
            images: [...document.images].map((img) => ({
              alt: img.alt,
              src: img.src,
              srcPrefix: img.src.slice(0, 32),
              width: img.naturalWidth,
              svgText: img.src.startsWith('data:image/svg+xml;base64,') ? atob(img.src.slice(26)) : '',
            })),
          }))()`);
          return origPrintToPdf(opts);
        };
      });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, pdfOut);
    await docRun.page.locator('#save-pdf').click();
    await docRun.page.waitForFunction(() => /Saved PDF/.test(document.getElementById('reader-status').textContent), { timeout: 30_000 });
    const pdfBytes = fs.readFileSync(pdfOut);
    assert.match(pdfBytes.subarray(0, 5).toString('ascii'), /^%PDF-/);
    assert.ok(pdfBytes.length > 5000, 'exported PDF should contain full document content');
    assert.match(pdfBytes.toString('latin1'), /\/Subtype\s+\/Image/, 'exported PDF must embed rendered diagram/local image');
    const capturedPrint = await docRun.app.evaluate(() => globalThis.__capturedPrintDom);
    assert.ok(capturedPrint, 'hidden print window should have rendered Revision B');
    assert.equal(capturedPrint.dir, 'rtl');
    assert.match(capturedPrint.text, /نسخه دوم سند پی‌دی‌اف/);
    assert.match(capturedPrint.text, /UNIQUE_REV_B_TOKEN_98765/);
    assert.doesNotMatch(capturedPrint.text, /راهنمای استقرار/);
    assert.ok(
      capturedPrint.paragraphs.includes(literalParagraphText),
      `plain paragraph containing ${literalDocPrefix} must remain byte-for-byte unchanged in print DOM`
    );
    assert.ok(
      capturedPrint.codeBlocks.includes(literalCodeText),
      `fenced code block containing ${literalDocPrefix} must remain byte-for-byte unchanged in print DOM`
    );
    assert.equal(capturedPrint.text.includes('mdreader://print-doc/'), false, 'print-doc URL must never leak into document text');
    const diagramImg = capturedPrint.images.find((i) => i.srcPrefix.startsWith('data:image/svg+xml;base64,'));
    const localImg = capturedPrint.images.find((i) => i.srcPrefix.startsWith('mdreader://print-doc/'));
    assert.ok(diagramImg && diagramImg.width > 0, 'Revision B Mermaid diagram must render in print window');
    assert.match(diagramImg.svgText, /SecondFirst/);
    assert.doesNotMatch(diagramImg.svgText, /Application/);
    assert.ok(localImg && localImg.width > 0, 'Local raster image must load via scoped mdreader://print-doc/ token');
    assert.match(localImg.src, /^mdreader:\/\/print-doc\/[a-f0-9]{24}\/[a-f0-9]{24}$/);

    // Print lifecycle hardening: canceled native print stays clean (no error status), failed native print
    // surfaces an error, and stalled print window load/readiness times out cleanly without blocking a later export.
    await docRun.app.evaluate(({ app }) => {
      globalThis.__canceledPrintWin = null;
      app.once('browser-window-created', (_event, win) => {
        globalThis.__canceledPrintWin = win;
        win.webContents.print = (_opts, cb) => setTimeout(() => cb(false, 'cancelled'), 20);
      });
    });
    await docRun.page.locator('#print').click();
    await docRun.app.evaluate(() => new Promise((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const check = () => {
        if (globalThis.__canceledPrintWin && globalThis.__canceledPrintWin.isDestroyed()) return resolve(true);
        if (Date.now() > deadline) return reject(new Error('Canceled print window did not close'));
        setTimeout(check, 25);
      };
      check();
    }));
    assert.doesNotMatch(
      await docRun.page.locator('#reader-status').innerText(),
      /Could not print/i,
      'canceled native print dialog must not report a print error'
    );

    await docRun.app.evaluate(({ app }) => {
      app.once('browser-window-created', (_event, win) => {
        win.webContents.print = (_opts, cb) => setTimeout(() => cb(false, 'failed'), 20);
      });
    });
    await docRun.page.locator('#print').click();
    await docRun.page.waitForFunction(() => /Could not print document/.test(document.getElementById('reader-status').textContent), { timeout: 15_000 });

    // Stalled printWin.loadURL -> must time out within the bounded load+ready phase and clean up printWin.
    const stalledPdfOut = path.join(tmp, 'stalled-should-not-exist.pdf');
    await docRun.app.evaluate(({ app, dialog }, target) => {
      globalThis.__stalledPrintWin = null;
      app.once('browser-window-created', (_event, win) => {
        globalThis.__stalledPrintWin = win;
        win.loadURL = () => new Promise(() => {});
      });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, stalledPdfOut);
    await docRun.page.locator('#save-pdf').click();
    await docRun.page.waitForFunction(() => /Could not save PDF/.test(document.getElementById('reader-status').textContent), { timeout: 20_000 });
    assert.equal(await docRun.app.evaluate(() => globalThis.__stalledPrintWin?.isDestroyed() === true), true, 'timed-out print window must be destroyed');
    assert.equal(fs.existsSync(stalledPdfOut), false, 'timed-out export must not write PDF');

    // Subsequent Save PDF after timeout must succeed cleanly (exporting guard reset).
    const postTimeoutPdf = path.join(tmp, 'after-timeout.pdf');
    await docRun.app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, postTimeoutPdf);
    await docRun.page.locator('#save-pdf').click();
    await docRun.page.waitForFunction(() => /Saved PDF to after-timeout\.pdf/.test(document.getElementById('reader-status').textContent), { timeout: 30_000 });
    assert.match(fs.readFileSync(postTimeoutPdf).subarray(0, 5).toString('ascii'), /^%PDF-/);

    // Owner-window close while a hidden print window is stalled during readiness must immediately destroy it.
    const [secondPage] = await Promise.all([
      docRun.app.waitForEvent('window'),
      docRun.app.evaluate(({ Menu }) => {
        const fileMenu = Menu.getApplicationMenu().items[0].submenu;
        fileMenu.items.find((item) => /New Window/.test(item.label)).click();
      }),
    ]);
    await secondPage.waitForLoadState('domcontentloaded');
    await secondPage.locator('#empty-state').waitFor({ state: 'visible', timeout: 15_000 });
    await docRun.app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, mainMd);
    await secondPage.locator('#empty-open').click();
    await secondPage.locator('#content h1').filter({ hasText: 'نسخه دوم سند پی‌دی‌اف' }).waitFor({ state: 'visible', timeout: 15_000 });
    await docRun.app.evaluate(({ app, dialog }, target) => {
      globalThis.__ownerClosePrintWin = null;
      globalThis.__ownerCloseReadinessStarted = false;
      app.once('browser-window-created', (_event, win) => {
        globalThis.__ownerClosePrintWin = win;
        win.webContents.executeJavaScript = () => {
          globalThis.__ownerCloseReadinessStarted = true;
          return new Promise(() => {});
        };
      });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, path.join(tmp, 'owner-closed.pdf'));
    await secondPage.locator('#save-pdf').click();
    await docRun.app.evaluate(() => new Promise((resolve, reject) => {
      const deadline = Date.now() + 8000;
      const check = () => {
        if (globalThis.__ownerCloseReadinessStarted) return resolve(true);
        if (Date.now() > deadline) return reject(new Error('Hidden print window never reached readiness wait'));
        setTimeout(check, 20);
      };
      check();
    }));
    const closeStart = performance.now();
    await secondPage.close();
    await docRun.app.evaluate(() => new Promise((resolve, reject) => {
      const deadline = Date.now() + 3000;
      const check = () => {
        if (globalThis.__ownerClosePrintWin?.isDestroyed()) return resolve(true);
        if (Date.now() > deadline) return reject(new Error('Hidden print window was not destroyed on owner close'));
        setTimeout(check, 20);
      };
      check();
    }));
    assert.ok(performance.now() - closeStart < 3000, 'owner close must destroy hidden print window promptly rather than waiting for readiness timeout');

    // Verify rejected external openExternal does not crash the app and another file can still open afterward.
    await docRun.app.evaluate(({ shell }) => {
      const orig = shell.openExternal.bind(shell);
      shell.openExternal = async () => { throw new Error('Simulated OS handler error'); };
      globalThis.__restoreOpenExternal = () => { shell.openExternal = orig; };
    });
    await docRun.page.getByRole('link', { name: 'لینک بیرونی' }).click();
    await docRun.page.waitForFunction(() => /Could not open external link/.test(document.getElementById('reader-status').textContent), { timeout: 10_000 });
    await docRun.app.evaluate(() => globalThis.__restoreOpenExternal());

    // Verify local raster token is denied via mdreader://doc/ if ancestor directory is replaced by a junction escape.
    const currentImgUrl = await docRun.page.getByAltText('تصویر محلی').getAttribute('src');
    assert.match(currentImgUrl, /^mdreader:\/\/doc\/\d+\/[a-f0-9]{24}$/);
    const probeImage = (url) => docRun.page.evaluate((u) => new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth > 0);
      img.onerror = () => resolve(false);
      img.src = u;
    }), url);
    assert.equal(await probeImage(currentImgUrl + '?probe=1'), true, 'legitimate local raster must load');
    const outsideAssets = path.join(tmp, 'outside-assets');
    fs.mkdirSync(outsideAssets, { recursive: true });
    fs.writeFileSync(path.join(outsideAssets, path.basename(imageName)), pixelPng);
    fs.rmSync(assetsSubDir, { recursive: true, force: true });
    fs.symlinkSync(outsideAssets, assetsSubDir, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      assert.equal(await probeImage(currentImgUrl + '?probe=2'), false, 'junction escape outside doc root must be denied by mdreader://doc/');
    } finally {
      fs.rmSync(assetsSubDir, { recursive: true, force: true });
      fs.mkdirSync(assetsSubDir, { recursive: true });
      fs.writeFileSync(path.join(docsDir, imageName), pixelPng);
    }

    // Restore original fullMarkdown for remaining link/restart assertions.
    fs.writeFileSync(mainMd, fullMarkdown, 'utf8');
    await docRun.page.locator('#content h1').filter({ hasText: 'راهنمای استقرار' }).waitFor({ state: 'visible', timeout: 15_000 });

    // Change preferences: font size -> 19, appearance -> dark, mode -> ltr
    assert.equal(await docRun.page.locator('#zoom-indicator').isHidden(), true, 'zoom indicator hidden before font-size change');
    await docRun.page.locator('#fontUp').click();
    await docRun.page.locator('#zoom-indicator').waitFor({ state: 'visible' });
    assert.equal(await docRun.page.locator('#zoom-indicator').textContent(), '106%');
    await docRun.page.locator('#fontUp').click();
    await docRun.page.waitForFunction(() => document.getElementById('fontValue').textContent === '19');
    assert.equal(await docRun.page.locator('#zoom-indicator').textContent(), '112%');
    // Reset via View menu -> returns to 100%, then restore to 19 via Ctrl+= twice for persistence check below.
    await docRun.app.evaluate(({ Menu }) => {
      const viewMenu = Menu.getApplicationMenu().items[2].submenu;
      viewMenu.items.find((item) => /Reset/.test(item.label)).click();
    });
    await docRun.page.waitForFunction(() => document.getElementById('zoom-indicator').textContent === '100%');
    await docRun.page.keyboard.press('Control+=');
    await docRun.page.waitForFunction(() => document.getElementById('zoom-indicator').textContent === '106%');
    await docRun.page.keyboard.press('Control+=');
    await docRun.page.waitForFunction(() => document.getElementById('zoom-indicator').textContent === '112%');
    await docRun.page.locator('#zoom-indicator').waitFor({ state: 'hidden', timeout: 4500 });
    await docRun.page.locator('#appearance').selectOption('dark');
    await docRun.page.locator('body[data-appearance="dark"]').waitFor();
    const darkSelects = await docRun.page.evaluate(() => ({
      rootScheme: getComputedStyle(document.documentElement).colorScheme,
      selectScheme: getComputedStyle(document.getElementById('appearance')).colorScheme,
      optionBg: getComputedStyle(document.querySelector('#appearance option')).backgroundColor,
      optionColor: getComputedStyle(document.querySelector('#appearance option')).color,
    }));
    assert.equal(darkSelects.rootScheme, 'dark');
    assert.equal(darkSelects.selectScheme, 'dark');
    assert.notEqual(darkSelects.optionBg, darkSelects.optionColor);
    assert.equal(darkSelects.optionBg, 'rgb(32, 35, 41)');
    assert.equal(darkSelects.optionColor, 'rgb(229, 233, 239)');
    await docRun.page.locator('button[data-mode="ltr"]').click();
    await docRun.page.waitForFunction(() => document.getElementById('content').getAttribute('dir') === 'ltr');

    // Measure memory before navigation/close
    memoryMetrics = await docRun.app.evaluate(({ app }) => {
      const appMetrics = app.getAppMetrics();
      const totalWorkingSetKB = appMetrics.reduce((sum, proc) => sum + (proc.memory?.workingSetSize || 0), 0);
      return {
        mainRssMiB: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(2)),
        totalWorkingSetMiB: Number((totalWorkingSetKB / 1024).toFixed(2)),
        processCount: appMetrics.length,
      };
    });

    // Follow relative link with Persian heading fragment
    await docRun.page.getByRole('link', { name: 'رفتن به بخش هدف' }).click();
    await docRun.page.locator('#content h1').filter({ hasText: 'سند دوم' }).waitFor({ state: 'visible', timeout: 15_000 });
    assert.deepEqual(pageErrors, []);
    await docRun.page.locator('#settings-open').click();
    await docRun.page.locator('#reader-settings [data-preference="widthMode"]').selectOption('full');
    await docRun.page.waitForFunction(() => document.body.style.getPropertyValue('--document-width') === '100%');
    await docRun.page.locator('#reader-settings [data-preference="fontPreset"]').selectOption('dastkhat');
    await docRun.page.waitForFunction(() => document.body.style.getPropertyValue('--prose-font') === 'Dastkhat');
  } finally {
    await docRun.app.close();
  }

  // 3. Restart packaged app and confirm preferences survived restart
  const restartRun = await launchPackaged([mainMd], userData);
  try {
    await restartRun.page.locator('#content h1').filter({ hasText: 'راهنمای استقرار' }).waitFor({ state: 'visible', timeout: 20_000 });
    assert.equal(await restartRun.page.locator('#fontValue').textContent(), '19');
    assert.equal(await restartRun.page.locator('body').getAttribute('data-appearance'), 'dark');
    assert.equal(await restartRun.page.locator('#content').getAttribute('dir'), 'ltr');
    assert.equal(await restartRun.page.locator('body').evaluate((body) => body.style.getPropertyValue('--document-width')), '100%');
    assert.equal(await restartRun.page.locator('body').evaluate((body) => body.style.getPropertyValue('--prose-font')), 'Dastkhat');
  } finally {
    await restartRun.app.close();
  }

  const installerBytes = fs.existsSync(nsisInstaller) ? fs.statSync(nsisInstaller).size : null;
  console.log('DESKTOP_METRICS:', JSON.stringify({
    emptyStartupMs: Number(emptyStartupMs.toFixed(2)),
    docStartupMs: Number(docStartupMs.toFixed(2)),
    installerBytes,
    installerMiB: installerBytes ? Number((installerBytes / 1024 / 1024).toFixed(2)) : null,
    ...memoryMetrics,
  }));
});

test('packaged desktop replaces file sessions and exports generated labels in the selected locale', { timeout: 65_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-desktop-sessions-'));
  const docs = {};
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    const index = path.join(dir, 'README.md');
    const child = path.join(dir, 'child.md');
    const end = path.join(dir, 'end.md');
    fs.writeFileSync(index, '---\nname: fixture\n---\n# ' + name +
      '\n\n[Child of ' + name + '](child.md#heading)\n\n![marker](missing.png)\n\n> [!NOTE]\n> Keep <script>literal</script>.\n');
    fs.writeFileSync(child, '# Child page ' + name + '\n\n## Heading\n\n[Old link](end.md)\n');
    fs.writeFileSync(end, '# Leaf');
    docs[name] = { index, child };
  }
  const { app, page } = await launchPackaged([docs.Alpha.index], path.join(tmp, 'profile'));
  try {
    await app.evaluate(({ ipcMain }) => {
      globalThis.__treeActions = [];
      ipcMain.on('md-reader:message', (_, message) => {
        if (message.type === 'fileTree') globalThis.__treeActions.push(message);
      });
    });
    const openFiles = () => page.locator('#files-toggle').click();
    const fileButton = (name) => page.locator('#files-list button[data-action="open"]').filter({ hasText: name });
    const expectDocument = (name) => page.locator('#content h1').getByText(name, { exact: true }).waitFor();
    await expectDocument('Alpha');
    await openFiles();
    const disclosure = page.locator('#files-list button[aria-label="Expand Child of Alpha"]');
    await disclosure.click();
    await fileButton('Old link').waitFor();
    fs.writeFileSync(docs.Alpha.child, '# Child page Alpha\n\n## Heading\n\n[Edited on disk](end.md)\n');
    await disclosure.click();
    await fileButton('Old link').waitFor({ state: 'detached' });
    await disclosure.click();
    await fileButton('Edited on disk').waitFor();
    await page.locator('#files-refresh').click();
    await disclosure.click();
    await fileButton('Edited on disk').waitFor();
    await fileButton('Child of Alpha').click();
    await expectDocument('Child page Alpha');
    const oldOpen = await app.evaluate(() => globalThis.__treeActions.findLast((message) => message.action === 'open'));
    await page.locator('#files-back').click();
    await expectDocument('Alpha');
    await fileButton('Edited on disk').waitFor();
    await page.locator('#files-forward').waitFor();

    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, docs.Beta.index);
    await page.locator('#open-file').click();
    await expectDocument('Beta');
    await page.locator('#files-panel').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#files-list').textContent(), '');
    assert.equal(await page.locator('#files-breadcrumb').textContent(), '');
    await openFiles();
    await fileButton('Child of Beta').waitFor();
    assert.equal(await page.locator('#files-back').isDisabled(), true);
    await page.evaluate((old) => {
      window.MdReaderHost.postMessage(old);
      window.MdReaderHost.postMessage({ ...old, action: 'expand' });
    }, oldOpen);
    await fileButton('Child of Beta').waitFor();
    await expectDocument('Beta');

    const shelf = path.join(path.dirname(docs.Beta.index), 'shelf');
    fs.mkdirSync(shelf);
    fs.writeFileSync(path.join(shelf, 'leaf.md'), '# Leaf on shelf');
    const filesMode = page.locator('#files-panel select');
    await filesMode.selectOption('folder');
    const shelfButton = page.locator('#files-list button[data-action="expand"]').filter({ hasText: 'shelf' });
    await shelfButton.click();
    await fileButton('leaf.md').waitFor();
    await filesMode.selectOption('linked');
    await fileButton('Child of Beta').waitFor();

    fs.writeFileSync(docs.Beta.index, '# Beta external edit\n\n[Replacement link](end.md)\n');
    await expectDocument('Beta external edit');
    await fileButton('Replacement link').waitFor();
    await fileButton('Child of Beta').waitFor({ state: 'detached' });
    await filesMode.selectOption('folder');
    await fileButton('leaf.md').waitFor();
    assert.equal(await shelfButton.getAttribute('aria-expanded'), 'true');
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = () => new Promise((resolve) => { globalThis.__chooseComplete = resolve; });
    });
    await page.locator('#files-choose').click();
    await page.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.id = 'fixture-drop';
      document.body.append(input);
    });
    await page.locator('#fixture-drop').setInputFiles(docs.Gamma.index);
    await page.evaluate(() => {
      const input = document.getElementById('fixture-drop');
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(input.files[0]);
      window.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
      input.remove();
    });
    await expectDocument('Gamma');
    await page.locator('#files-panel').waitFor({ state: 'hidden' });
    await app.evaluate((target) => globalThis.__chooseComplete({ canceled: false, filePaths: [target] }), path.dirname(docs.Alpha.index));
    await openFiles();
    await page.locator('#files-breadcrumb').getByRole('button', { name: 'Gamma' }).waitFor();
    assert.equal(await page.locator('#files-back').isDisabled(), true);

    await page.locator('#settings-open').click();
    const language = page.locator('#reader-settings [data-preference="language"]');
    for (const [locale, image] of [['fa', /تصویر در دسترس نیست/], ['en', /Image unavailable/], ['ar', /الصورة غير متاحة/]]) {
      await language.selectOption(locale);
      await page.locator('html[lang="' + locale + '"]').waitFor();
      await page.getByRole('img', { name: image, includeHidden: true }).waitFor({ state: 'attached' });
    }
    await page.locator('#settings-close').click();
    const output = path.join(tmp, 'localized.pdf');
    await app.evaluate(({ app, dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      app.on('browser-window-created', (_event, win) => {
        win.webContents.on('did-finish-load', async () => {
          if (!win.webContents.getURL().startsWith('mdreader://print/')) return;
          globalThis.__localizedPrint = await win.webContents.executeJavaScript(
            '({ language: document.documentElement.lang, image: document.querySelector(".missing-image").textContent, ' +
            'frontmatter: document.querySelector("summary").textContent, note: document.querySelector(".admonition-title").textContent, ' +
            'escaped: document.getElementById("content").textContent.includes("<script>literal</script>"), scripts: document.querySelectorAll("#content script").length })'
          );
        });
      });
    }, output);
    await page.locator('#save-pdf').click();
    await page.waitForFunction(() => /localized\.pdf/.test(document.getElementById('reader-status').textContent));
    assert.ok(fs.statSync(output).size > 1000);
    const print = await app.evaluate(() => globalThis.__localizedPrint);
    assert.equal(print.language, 'ar');
    assert.match(print.image, /الصورة غير متاحة.*marker/);
    assert.equal(print.frontmatter, 'البيانات الوصفية الأولية');
    assert.equal(print.note, 'ملاحظة');
    assert.equal(print.escaped, true);
    assert.equal(print.scripts, 0);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('packaged Visual fallback preserves recovery on copy failure, bounds oversized pastes, and recovers lost Save As ack', { timeout: 65_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-desktop-recovery-'));
  const docFile = path.join(tmp, 'fallback.md');
  const collision = path.join(tmp, 'existing.md');
  const initial = '# Desktop fallback\n\nSeed paragraph\n\n| A | B |\n| --- | --- |\n| one | two |\n';
  fs.writeFileSync(docFile, initial, 'utf8');
  fs.writeFileSync(collision, 'already exists', 'utf8');
  let app;
  try {
    const launched = await launchPackaged([docFile], path.join(tmp, 'profile'));
    app = launched.app;
    const { page } = launched;
    await page.locator('#content h1', { hasText: 'Desktop fallback' }).waitFor();

    const pasteInto = (locator, text) => locator.evaluate((element, value) => {
      const data = new DataTransfer();
      data.setData('text/plain', value);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);

    await page.locator('#visual-mode').click();
    await page.locator('#markdown-visual .visual-block td').first().click();
    const prose = page.locator('.ProseMirror');
    await prose.locator('table').waitFor();
    await pasteInto(prose, 'line1\nline2');
    await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Open Source', exact: true }).waitFor();

    // Clipboard failure shows error and preserves draft + attempt without discarding.
    await app.evaluate(({ clipboard }) => {
      globalThis.__origWriteText = clipboard.writeText.bind(clipboard);
      clipboard.writeText = () => { throw new Error('Simulated clipboard error'); };
    });
    await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
    await page.getByText(/Could not copy draft to clipboard/i).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);
    assert.equal(await page.getByRole('button', { name: 'Load current text', exact: true }).isVisible(), true);

    // Restored clipboard copies full recovery payload non-destructively.
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = globalThis.__origWriteText;
    });
    await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
    await page.getByText('Draft copied to clipboard.', { exact: true }).waitFor();
    const copied = JSON.parse(await app.evaluate(({ clipboard }) => clipboard.readText()));
    assert.match(copied.markdown, /Desktop fallback/);
    assert.match(JSON.stringify(copied.attemptedBlock.visualBlock), /line2/);

    // External disk edit while attempt is unresolved must preserve the original attempt/Markdown and block unrelated edits.
    const externalDiskText = 'External prefix before table\n\n' + initial;
    fs.writeFileSync(docFile, externalDiskText, 'utf8');
    await page.locator('#editor-pane .editor-status').first().getByText(/changed in another editor/i).waitFor({ timeout: 5000 });
    await page.locator('#markdown-visual .visual-block p', { hasText: 'Seed paragraph' }).click();
    await page.waitForTimeout(80);
    await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
    await page.getByText('Draft copied to clipboard.', { exact: true }).waitFor();
    const copiedAfterDisk = JSON.parse(await app.evaluate(({ clipboard }) => clipboard.readText()));
    assert.equal(copiedAfterDisk.markdown, initial);
    assert.match(JSON.stringify(copiedAfterDisk.attemptedBlock.visualBlock), /line2/);

    // Open Source switches to Raw non-destructively (showing original draft and retaining attempt for Copy until Load current text).
    await page.getByRole('button', { name: 'Open Source', exact: true }).click();
    const raw = page.locator('#markdown-source');
    await raw.waitFor();
    assert.equal(await raw.inputValue(), initial);
    assert.equal(await page.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);
    await page.getByRole('button', { name: 'Load current text', exact: true }).click();
    await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await raw.inputValue(), externalDiskText);

    // Visual repeated 120 KiB pastes stop at the recovery cap and Undo returns cleanly.
    await page.locator('#visual-mode').click();
    await page.locator('#markdown-visual .visual-block p', { hasText: 'Seed paragraph' }).click();
    await prose.waitFor();
    let admitted = 0;
    for (let i = 1; i <= 5; i++) {
      const marker = `DESK_${i}_`;
      const before = await prose.innerText();
      await pasteInto(prose, marker + 'd'.repeat(120 * 1024 - marker.length));
      await page.waitForTimeout(50);
      const after = await prose.innerText();
      if (after !== before) admitted++;
      else break;
    }
    assert.ok(admitted >= 3 && admitted <= 4, `expected 3-4 admitted chunks, got ${admitted}`);
    await page.locator('#reader-status').getByText(/exceeds the Visual recovery limit/i).waitFor();
    for (let i = 0; i < admitted; i++) await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'Seed paragraph');

    // Save As while native dialog stays open across 5s sync + dropped final editorSaveResult -> Retry synchronization recovers with zero duplicate dialog.
    await page.locator('#edit').click();
    await raw.waitFor();
    await raw.fill('# Desktop fallback\n\nUpdated for Save As sync\n');
    await page.locator('#editor-pane[aria-busy="false"]').waitFor();
    await app.evaluate(({ BrowserWindow, dialog }, target) => {
      globalThis.__saveAsDialogs = 0;
      globalThis.__releaseSaveAsDialog = null;
      const win = BrowserWindow.getAllWindows()[0];
      const origSend = win.webContents.send.bind(win.webContents);
      globalThis.__dropNextSaveResult = true;
      win.webContents.send = (channel, payload, ...rest) => {
        if (channel === 'md-reader:message' && payload?.type === 'editorSaveResult' && globalThis.__dropNextSaveResult) {
          globalThis.__dropNextSaveResult = false;
          return;
        }
        return origSend(channel, payload, ...rest);
      };
      dialog.showSaveDialog = () => {
        globalThis.__saveAsDialogs++;
        return new Promise((resolve) => {
          globalThis.__releaseSaveAsDialog = () => resolve({ canceled: false, filePath: target });
        });
      };
    }, collision);

    await page.getByRole('button', { name: 'Save As', exact: true }).click();
    const retryBtn = page.getByRole('button', { name: 'Retry synchronization', exact: true });
    await retryBtn.waitFor({ timeout: 9000 });
    assert.equal(await app.evaluate(() => globalThis.__saveAsDialogs), 1, 'pending Save As must not reopen dialog on sync');
    assert.equal(await page.locator('#editor-pane').getAttribute('aria-busy'), 'true');

    // Release dialog (fails with EEXIST -> 'exists'), original editorSaveResult is dropped -> Retry recovers without reopening dialog.
    await app.evaluate(() => globalThis.__releaseSaveAsDialog());
    await page.waitForTimeout(200);
    assert.equal(await retryBtn.isVisible(), true);
    await retryBtn.click();
    await page.getByText('That file already exists. Choose a new filename to save the draft.', { exact: true }).waitFor({ timeout: 5000 });
    await retryBtn.waitFor({ state: 'hidden' });
    assert.equal(await app.evaluate(() => globalThis.__saveAsDialogs), 1, 'Retry synchronization must never duplicate Save As');
    assert.equal(await page.locator('#editor-pane').getAttribute('aria-busy'), 'false');
    assert.match(await raw.inputValue(), /Updated for Save As sync/);
  } finally {
    await app?.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); }).catch(() => {});
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});

test('packaged desktop supports cross-block Visual Undo/Redo via shortcuts and toolbar while preserving CRLF and BOM', { timeout: 65_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-visual-undo-e2e-'));
  const file = path.join(tmp, 'undo.md');
  const original = '\uFEFF# عنوان\r\n\r\nپاراگراف کلید\u200cواژه\r\n\r\nSecond paragraph\r\n\r\n~~~mermaid\r\nflowchart TD\r\n  A --> B\r\n~~~\r\n';
  fs.writeFileSync(file, original, 'utf8');
  let app;
  try {
    const launched = await launchPackaged([file], path.join(tmp, 'profile'));
    app = launched.app;
    const { page } = launched;
    await page.locator('#content h1', { hasText: 'عنوان' }).waitFor();

    // Verify platform-aligned Edit menu Redo accelerator (Ctrl+Y on Windows/Linux, Cmd+Shift+Z on macOS).
    const editAccelerators = await app.evaluate(({ Menu }) => {
      const editMenu = Menu.getApplicationMenu().items[1].submenu;
      return editMenu.items.slice(0, 2).map((item) => ({ label: item.label, accelerator: item.accelerator }));
    });
    assert.equal(editAccelerators[0].accelerator, 'CmdOrCtrl+Z');
    assert.equal(editAccelerators[1].accelerator, process.platform === 'darwin' ? 'Cmd+Shift+Z' : 'Ctrl+Y');
    const mainSource = fs.readFileSync(path.join(desktopRoot, 'main.js'), 'utf8');
    assert.match(mainSource, /platform === 'darwin' \? 'Cmd\+Shift\+Z' : 'Ctrl\+Y'/);

    await page.locator('#visual-mode').click();
    const prose = page.locator('.ProseMirror');
    const undoBtn = page.getByRole('button', { name: 'Undo', exact: true });
    const redoBtn = page.getByRole('button', { name: 'Redo', exact: true });
    const waitIdle = () => page.locator('#editor-pane[aria-busy="false"]').waitFor();

    // Edit block A
    await page.locator('#markdown-visual .visual-block p', { hasText: 'پاراگراف' }).click();
    await prose.waitFor();
    await prose.press('End');
    await page.keyboard.insertText(' الف');
    await waitIdle();

    // Edit block B
    await page.locator('#markdown-visual .visual-block p', { hasText: 'Second paragraph' }).click();
    await prose.getByText('Second paragraph').waitFor();
    await prose.press('End');
    await page.keyboard.insertText(' beta');
    await waitIdle();

    // Edit opaque Mermaid block
    await page.getByRole('button', { name: 'Edit the source of this block' }).click();
    const opaqueBox = page.locator('#markdown-visual textarea');
    await opaqueBox.waitFor();
    await opaqueBox.fill('~~~mermaid\nflowchart TD\n  A --> Z\n~~~');
    await waitIdle();

    // Undo opaque via Ctrl+Z (through Electron menu -> Visual history), undo B via toolbar, undo A via Ctrl+Z.
    await page.keyboard.press('Control+z');
    await waitIdle();
    assert.match(await opaqueBox.inputValue(), /A --> B/);

    await undoBtn.click();
    await waitIdle();
    await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'Second paragraph');

    await page.keyboard.press('Control+z');
    await waitIdle();
    await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'پاراگراف کلید\u200cواژه');
    assert.equal(await undoBtn.isDisabled(), true);

    // Redo A via Ctrl+Y (Electron Edit menu accelerator), Redo B via Ctrl+Shift+Z (keyboard fallback), Save and verify BOM + CRLF on disk!
    await page.keyboard.press('Control+y');
    await waitIdle();
    await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'پاراگراف کلید\u200cواژه الف');

    await page.keyboard.press('Control+Shift+z');
    await waitIdle();
    await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'Second paragraph beta');

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByText('Markdown saved.', { exact: true }).waitFor();
    const saved = fs.readFileSync(file, 'utf8');
    assert.equal(
      saved,
      original.replace('پاراگراف کلید\u200cواژه', 'پاراگراف کلید\u200cواژه الف').replace('Second paragraph', 'Second paragraph beta')
    );
  } finally {
    await app?.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); }).catch(() => {});
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
