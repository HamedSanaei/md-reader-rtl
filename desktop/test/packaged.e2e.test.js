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
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page, launchStart: t0 };
}

test('packaged Windows app launches empty state, enforces strict security sandbox, and renders full bilingual Markdown offline', { timeout: 120_000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-desktop-e2e-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const userData = path.join(tmp, 'user-data');
  const docsDir = path.join(tmp, 'پوشه آزمایشی با فاصله');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(docsDir, { recursive: true });

  const pixelPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
  const imageName = 'تصویر نمونه.png';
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

    // Save PDF end-to-end
    const pdfOut = path.join(tmp, 'exported.pdf');
    await docRun.app.evaluate(({ dialog }, target) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    }, pdfOut);
    await docRun.page.locator('#save-pdf').click();
    await docRun.page.waitForFunction(() => /Saved PDF/.test(document.getElementById('reader-status').textContent), { timeout: 30_000 });
    const pdfBytes = fs.readFileSync(pdfOut);
    assert.match(pdfBytes.subarray(0, 5).toString('ascii'), /^%PDF-/);
    assert.ok(pdfBytes.length > 5000, 'exported PDF should contain full document content');

    // Change preferences: font size -> 19, appearance -> dark, mode -> ltr
    await docRun.page.locator('#fontUp').click();
    await docRun.page.locator('#fontUp').click();
    await docRun.page.waitForFunction(() => document.getElementById('fontValue').textContent === '19');
    await docRun.page.locator('#appearance').selectOption('dark');
    await docRun.page.locator('body[data-appearance="dark"]').waitFor();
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
