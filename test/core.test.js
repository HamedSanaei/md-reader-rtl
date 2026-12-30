'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { classifyLink, splitLink, validMessage, isRasterPath } = require('../src/policy');
const { localPaths } = require('../src/resources');
const { readerSettings, typography } = require('../src/settings');
const { printPage } = require('../src/print');
const { shell } = require('../src/shell');
const {
  MAX_DIRECTIVE_LENGTH, buildMermaidConfig, diagramSourceError, isDiagramImage, parseDiagramSource,
} = require('../src/diagram-policy');
const {
  MAX_VISUAL_LENGTH, MAX_VISUAL_RECOVERY, buildRecoveryPayload, validEditorMessage,
} = require('../src/editing');

test('link classification only admits explicit web/email, fragments, and relative files', () => {
  for (const href of ['https://example.org/', 'http://example.org/', 'mailto:docs@example.org']) {
    assert.equal(classifyLink(href), 'external');
  }
  for (const href of [
    'command:extension.doThing', 'file:///a.md', 'data:text/html,tag', 'javascript:scheme', 'vscode://file/a',
    '//example.org/file', '%2F%2Fexample.org/file', 'C:/docs/a.md', '%5Cfolder/file.md',
    'a%00.md', 'a%3Ab.md', '/absolute.md', 'https://a@example.org', 'https://', 'mailto:a%0Ab@example.org',
  ]) assert.equal(classifyLink(href), null, href);
  assert.equal(classifyLink('#%D8%B3%D9%84%D8%A7%D9%85'), 'anchor');
  assert.equal(classifyLink('#bad%20%'), null);
  assert.deepEqual(splitLink('../assets/%D9%86%D9%85%D9%88%D9%86%D9%87%20%23.png?size=small#%D9%81%D8%B5%D9%84'), {
    file: '../assets/نمونه #.png', fragment: 'فصل',
  });
  assert.ok(isRasterPath('assets/sample.JPEG?size=small#part'));
  assert.ok(!isRasterPath('asset.svg'));
  assert.ok(!isRasterPath('https://example.org/asset.png'));
});

test('resources resolve encoded assets, enforce roots, and reject symlink escapes', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-paths-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const workspace = path.join(folder, 'workspace');
  const nested = path.join(workspace, 'docs');
  const assets = path.join(workspace, 'assets');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(assets);
  const image = path.join(assets, 'نمونه #.png');
  fs.writeFileSync(image, '');
  fs.writeFileSync(path.join(folder, 'private.md'), '');
  const resolve = localPaths(nested, workspace);
  const url = '../assets/' + encodeURIComponent('نمونه #.png') + '?v=2#part';
  assert.equal(resolve(url, true), fs.realpathSync(image));
  assert.equal(resolve('../assets/missing.png', true), null);
  assert.equal(resolve('../../private.md'), null);
  assert.equal(resolve('../assets/'), null);
  assert.equal(localPaths(nested)(url, true), null, 'standalone files use their own directory');
  fs.symlinkSync(folder, path.join(workspace, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(resolve('../external/private.md'), null);
});

test('webview message values and typography are bounded and validated', () => {
  for (const message of [null, {}, { type: 'setMode', value: 'bad' }, { type: 'print', diagrams: [] },
    { type: 'setAppearance', value: 'custom' }, { type: 'setFontSize', value: Infinity }, { type: 'link', href: 'command:test' }]) {
    assert.equal(validMessage(message), false);
  }
  assert.ok(validMessage({ type: 'print', diagrams: [], revision: 1 }));
  assert.ok(validMessage({ type: 'link', href: '../doc.md#عنوان' }));
  const defaults = readerSettings({}, 'invalid', 19);
  assert.equal(defaults.fontSize, 19);
  assert.equal(defaults.mode, 'auto');
  assert.equal(defaults.appearance, 'auto');
  const settings = readerSettings({
    fontSize: 100, lineHeight: 0, documentWidth: 5000,
    fontFamily: '"Noto Sans Arabic", Tahoma, sans-serif', codeFontFamily: 'url(http://example.org/font)',
  }, 'rtl');
  assert.equal(settings.fontSize, 32);
  assert.equal(settings.documentWidth, 1800);
  assert.equal(settings.lineHeight, 1.2);
  assert.equal(settings.fontFamily, '"Noto Sans Arabic", Tahoma, sans-serif');
  assert.equal(settings.codeFontFamily, '');
  assert.match(typography(settings), /--prose-font:"Noto Sans Arabic"/);
});

test('print HTML reuses typography and nonce CSP and inserts diagrams only as images', () => {
  const source = '<figure class="diagram" dir="ltr"><pre class="diagram-source"><code>source</code></pre></figure>';
  const payload = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>').toString('base64');
  assert.ok(isDiagramImage(payload));
  const print = printPage({
    html: source + source, dir: 'rtl', settings: readerSettings({ lineHeight: 1.5 }, 'rtl', 21),
    title: 'A < B', css: 'file:///style.css', katexCss: 'file:///katex.min.css', scriptNonce: 'test-nonce',
    diagrams: [{ index: 0, payload }, { index: 1, payload: 'javascript:scheme' }],
  });
  assert.match(print, /<title>A &lt; B<\/title>/);
  assert.match(print, /style="--fs:21px;--line-height:1.5/);
  assert.match(print, /id="content" dir="rtl"/);
  assert.match(print, /img-src file: data:; font-src file:/);
  assert.match(print, /script-src 'nonce-test-nonce'/);
  assert.equal((print.match(/data:image\/svg\+xml;base64,/g) || []).length, 1);
  assert.match(print, /<pre class="diagram-source">/);
  assert.doesNotMatch(print, /<svg|javascript:/);
});

test('webview shell escapes attributes and applies the CSP before executable code', () => {
  const html = shell({ css: 'a"b', js: 'viewer.js', nonce: 'abc', csp: "default-src 'none'; script-src 'nonce-abc'" });
  assert.match(html, /href="a&quot;b"/);
  assert.match(html, /<script[^>]*nonce="abc"[^>]*src="viewer.js"/);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'));
});

test('Mermaid directive parser allows safe visual settings and strips directives cleanly', () => {
  const issue22 = [
    '%%{init: {"theme":"base","flowchart":{"curve":"linear","nodeSpacing":44,"rankSpacing":48}}}%%',
    'flowchart TD',
    '    A[Application] --> B[Database]',
  ].join('\n');
  const parsed = parseDiagramSource(issue22);
  assert.equal(parsed.error, null);
  assert.equal(parsed.warning, null);
  assert.deepEqual(parsed.ignored, []);
  assert.deepEqual(parsed.config, {
    theme: 'base',
    flowchart: { curve: 'linear', nodeSpacing: 44, rankSpacing: 48 },
  });
  assert.equal(parsed.source, 'flowchart TD\n    A[Application] --> B[Database]');
  assert.doesNotMatch(parsed.source, /%%\{/);

  const multiline = '%%{initialize:\n  {\n    "theme": "forest",\n    "flowchart": { "curve": "stepAfter" }\n  }\n}%%\r\nflowchart LR\r\n  A --> B';
  const multiParsed = parseDiagramSource(multiline);
  assert.equal(multiParsed.error, null);
  assert.deepEqual(multiParsed.config, { theme: 'forest', flowchart: { curve: 'stepAfter' } });
  assert.equal(multiParsed.source, 'flowchart LR\r\n  A --> B');

  const plain = parseDiagramSource('flowchart LR\n  A --> B');
  assert.equal(plain.error, null);
  assert.deepEqual(plain.config, {});
  assert.equal(plain.source, 'flowchart LR\n  A --> B');
});

test('Mermaid directive policy ignores unsafe/unsupported options and enforces mandatory security defaults', () => {
  const mixed = [
    '%%{init: {"theme":"base","securityLevel":"loose","secure":[],"themeCSS":"body{display:none}","themeVariables":{"primaryColor":"red"},"htmlLabels":true,"fontFamily":"url(https://evil.test)","maxEdges":99999,"maxTextSize":999999,"startOnLoad":true,"flowchart":{"curve":"linear","nodeSpacing":44,"rankSpacing":5000,"htmlLabels":true,"useMaxWidth":false,"nested":{"a":1}}}}%%',
    'flowchart TD',
    '  A --> B',
  ].join('\n');
  const parsed = parseDiagramSource(mixed);
  assert.equal(parsed.error, null);
  assert.deepEqual(parsed.config, { theme: 'base', flowchart: { curve: 'linear', nodeSpacing: 44 } });
  assert.ok(parsed.ignored.includes('securityLevel'));
  assert.ok(parsed.ignored.includes('secure'));
  assert.ok(parsed.ignored.includes('themeCSS'));
  assert.ok(parsed.ignored.includes('htmlLabels'));
  assert.ok(parsed.ignored.includes('flowchart.htmlLabels'));
  assert.ok(parsed.ignored.includes('flowchart.rankSpacing'));
  assert.ok(parsed.ignored.includes('flowchart.nested'));
  assert.match(parsed.warning, /^Ignored unsupported Mermaid configuration:/);

  const built = buildMermaidConfig(parsed.config, 'dark', 'Vazirmatn, sans-serif');
  assert.equal(built.securityLevel, 'strict');
  assert.equal(built.startOnLoad, false);
  assert.equal(built.htmlLabels, false);
  assert.equal(built.maxEdges, 500);
  assert.equal(built.maxTextSize, 40_000);
  assert.equal(built.theme, 'base');
  assert.equal(built.fontFamily, 'Vazirmatn, sans-serif');
  assert.deepEqual(built.themeVariables, { fontFamily: 'Vazirmatn, sans-serif' });
  assert.deepEqual(built.flowchart, { htmlLabels: false, curve: 'linear', nodeSpacing: 44 });

  // Unexpected types for allowed keys are ignored cleanly rather than applied.
  const badTypes = parseDiagramSource('%%{init: {"theme":123,"flowchart":"invalid"}}%%\nflowchart TD\n  A --> B');
  assert.equal(badTypes.error, null);
  assert.deepEqual(badTypes.config, {});
  assert.deepEqual(badTypes.ignored, ['theme', 'flowchart']);

  const badSpacing = parseDiagramSource('%%{init: {"flowchart":{"nodeSpacing":"44","rankSpacing":5,"curve":"invalidCurve"}}}%%\nflowchart TD\n  A --> B');
  assert.equal(badSpacing.error, null);
  assert.deepEqual(badSpacing.config, {});
  assert.deepEqual(badSpacing.ignored, ['flowchart.nodeSpacing', 'flowchart.rankSpacing', 'flowchart.curve']);

  // Fresh default config when no directive is supplied respects light/dark appearance.
  assert.equal(buildMermaidConfig({}, 'dark', 'Vazirmatn').theme, 'dark');
  assert.equal(buildMermaidConfig({}, 'light', 'Vazirmatn').theme, 'default');
  assert.deepEqual(buildMermaidConfig({ securityLevel: 'loose', theme: 'unknown' }, 'light', 'Vazirmatn'), {
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    htmlLabels: false,
    arrowMarkerAbsolute: false,
    maxTextSize: 40_000,
    maxEdges: 500,
    theme: 'default',
    fontFamily: 'Vazirmatn',
    themeVariables: { fontFamily: 'Vazirmatn' },
    flowchart: { htmlLabels: false },
  });
});

test('Mermaid directive parser fails closed on malformed, duplicate, oversized, frontmatter, and prototype-pollution inputs', () => {
  const cases = [
    ['YAML frontmatter', '---\nconfig:\n  theme: base\n---\nflowchart LR\n  A --> B', /frontmatter/i],
    ['YAML frontmatter hidden after directive', '%%{init: {"theme":"base"}}%%\n---\nconfig:\n  securityLevel: loose\n---\nflowchart LR\n  A --> B', /frontmatter/i],
    ['unclosed directive', '%%{init: {"theme":"base"}\nflowchart LR\n  A --> B', /missing closing/i],
    ['invalid JSON syntax', "%%{init: {'theme': 'base'}}%%\nflowchart LR\n  A --> B", /valid JSON/i],
    ['non-object JSON root', '%%{init: ["base"]}%%\nflowchart LR\n  A --> B', /JSON object/i],
    ['unrecognized directive type', '%%{config: {"theme":"base"}}%%\nflowchart LR\n  A --> B', /Unsupported or malformed/i],
    ['inline ambiguous directive', 'flowchart LR\n  A %%{init: {"theme":"base"}}%% --> B', /own line/i],
    ['duplicate directives', '%%{init: {"theme":"base"}}%%\n%%{init: {"theme":"forest"}}%%\nflowchart LR\n  A --> B', /Multiple/i],
    ['nested opening delimiter', '%%{init: {"a":"%%{"}}%%\nflowchart LR\n  A --> B', /Multiple/i],
    ['oversized directive', `%%{init: {"note":"${'x'.repeat(MAX_DIRECTIVE_LENGTH)}"}}%%\nflowchart LR\n  A --> B`, /size limit/i],
    ['top-level __proto__', '%%{init: {"__proto__":{"polluted":true},"theme":"base"}}%%\nflowchart LR\n  A --> B', /forbidden property/i],
    ['nested constructor', '%%{init: {"flowchart":{"constructor":{"prototype":{"x":1}}}}}%%\nflowchart LR\n  A --> B', /forbidden property/i],
    ['prototype key in array', '%%{init: {"extra":[{"prototype":{}}]}}%%\nflowchart LR\n  A --> B', /forbidden property/i],
    ['directive only with empty body', '%%{init: {"theme":"base"}}%%\n', /empty/i],
    ['excessive nesting depth', '%%{init: {"a":{"b":{"c":{"d":{"e":1}}}}}}%%\nflowchart LR\n  A --> B', /nesting depth/i],
  ];
  for (const [label, input, pattern] of cases) {
    const result = parseDiagramSource(input);
    assert.ok(result.error, `Expected error for ${label}`);
    assert.match(result.error, pattern, label);
    assert.equal(diagramSourceError(input), result.error, label);
  }
  assert.equal(({}).polluted, undefined, 'Object.prototype must never be polluted');
});

test('recovery payload builder preserves session, revision, markdown draft, and attempted block while message bounds hold', () => {
  const session = '2cbabc58-fa8f-444d-a8fc-f290695476f9';
  assert.equal(buildRecoveryPayload({ session, revision: 3, markdown: '# Draft\n' }), '# Draft\n');
  const attempt = JSON.stringify({ start: 10, end: 24, source: '| a | b |', visualBlock: { type: 'doc', content: [] } });
  const combined = JSON.parse(buildRecoveryPayload({ session, revision: 3, markdown: '# Ack\n\nPending', attempt }));
  assert.equal(combined.session, session);
  assert.equal(combined.revision, 3);
  assert.equal(combined.markdown, '# Ack\n\nPending');
  assert.deepEqual(combined.attemptedBlock, { start: 10, end: 24, source: '| a | b |', visualBlock: { type: 'doc', content: [] } });

  assert.equal(validEditorMessage({ type: 'editorCopyDraft', session, request: 1, value: 'ok' }), true);
  assert.equal(validEditorMessage({ type: 'editorCopyDraft', session, request: 0, value: 'ok' }), false);
  assert.equal(validEditorMessage({
    type: 'editorDraft', session, revision: 1, sequence: 1,
    value: 'a'.repeat(MAX_VISUAL_LENGTH), attempt: 'b'.repeat(MAX_VISUAL_RECOVERY),
  }), true);
  assert.equal(validEditorMessage({
    type: 'editorDraft', session, revision: 1, sequence: 1,
    value: 'ok', attempt: 'b'.repeat(MAX_VISUAL_RECOVERY + 1),
  }), false);
});
