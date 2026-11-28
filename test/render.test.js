'use strict';
const assert = require('assert');
const { render, slugify } = require('../src/render');

let r = render('# سلام دنیا\n\nThis is English.\n\nفایل `config.json` را باز کن.');
assert.match(r.html, /<h1[^>]*dir="rtl"/, 'Persian heading is RTL');
assert.match(r.html, /<p dir="ltr">This is English/, 'English paragraph is LTR');
assert.match(r.html, /<p dir="rtl">فایل/, 'inline code does not flip a Persian line');

r = render('**Peyman** گفت که این فایل درست است');
assert.match(r.html, /<p dir="rtl">/, 'Persian line starting with an English word stays RTL');
assert.strictEqual(r.dir, 'rtl');

r = render('- یک\n- دو\n  - سه\n');
assert.strictEqual((r.html.match(/dir=/g) || []).length, 1, 'a list gets one direction');

r = render('| نام | سن |\n|---|---|\n| علی | ۲۰ |\n');
assert.match(r.html, /<table dir="rtl">/, 'table direction is set on the table');

r = render('سلام\n\nHello', { mode: 'ltr' });
assert.ok(!r.html.includes('dir='), 'forced mode sets no block direction');
assert.strictEqual(r.dir, 'ltr');

r = render('---\nname: x\n---\n\n# عنوان\n');
assert.match(r.html, /<details class="frontmatter"[\s\S]*name: x/, 'frontmatter is folded');
assert.ok(!r.html.includes('<hr'), 'frontmatter is not rendered as a rule');

r = render('# عنوان فارسی!\n\n# عنوان فارسی!\n');
assert.match(r.html, /id="عنوان-فارسی"/, 'Persian heading id');
assert.match(r.html, /id="عنوان-فارسی-1"/, 'repeated heading id is unique');

const resolved = [];
r = render('![a](<../تصاویر/image 1.png?size=2#view>) ![b](https://example.com/z.png) ![c](local.svg)', {
  resolveImage(source) {
    resolved.push(source);
    return 'R/image-1.png?a=1&b=2';
  },
});
assert.deepStrictEqual(resolved, ['../%D8%AA%D8%B5%D8%A7%D9%88%DB%8C%D8%B1/image%201.png?size=2#view']);
assert.match(r.html, /src="R\/image-1.png\?a=1&amp;b=2"/, 'resolved raster URL is HTML-escaped');
assert.strictEqual((r.html.match(/class="missing-image"/g) || []).length, 2, 'remote and SVG images have inert fallbacks');
assert.doesNotMatch(r.html, /example\.com|local\.svg/);
assert.match(render('![a](lost.png)', { resolveImage: () => null }).html, /Image unavailable: a/);

r = render('- [x] done\n- [ ] open\n');
assert.match(r.html, /task-list-item-checkbox/, 'task list renders');

r = render('﻿# Hi\n');
assert.match(r.html, /<h1/, 'BOM is ignored');

// Heading IDs are globally unique across repeated headings and naturally suffixed headings.
r = render('# راهنما\n\n## راهنما-1\n\n### راهنما\n\n# `API` and *examples*\n\n# العربية');
assert.deepStrictEqual(r.headings, [
  { id: 'راهنما', text: 'راهنما', level: 1 },
  { id: 'راهنما-1', text: 'راهنما-1', level: 2 },
  { id: 'راهنما-2', text: 'راهنما', level: 3 },
  { id: 'api-and-examples', text: 'API and examples', level: 1 },
  { id: 'العربية', text: 'العربية', level: 1 },
]);
assert.strictEqual(slugify('Cafe\u0301!'), 'café');

r = render('برای اجرای برنامه `client.get()` را در مسیر docs/setup.md بررسی کنید (2026-11-28): <https://example.com/api>.\n\n' +
  '> شرح عربي للمشروع\n>\n> Use the API here.\n\n' +
  '- [x] پرونده باز است\n  - English child list\n    - مثال عربي آخر\n');
assert.match(r.html, /<p dir="rtl">برای/);
assert.match(r.html, /<bdi dir="ltr"><code>client\.get\(\)<\/code><\/bdi>/);
assert.match(r.html, /<bdi dir="ltr">docs\/setup\.md<\/bdi>/);
assert.match(r.html, /\(<bdi dir="ltr">2026-11-28<\/bdi>\)/);
assert.match(r.html, /<a href="https:\/\/example\.com\/api" dir="ltr">/);
assert.match(r.html, /<p dir="ltr">Use the API here/);
assert.match(r.html, /<ul dir="ltr">\s*<li>English child list/);
assert.match(r.html, /<ul dir="rtl">\s*<li>مثال عربي آخر/);
assert.strictEqual(render('Hello', { mode: 'rtl' }).dir, 'rtl');
assert.match(render('نفّذ client.get() هنا.').html, /<bdi dir="ltr">client\.get\(\)<\/bdi>/);

r = render('| نام | روش | نتيجة |\n|:---|:---:|---:|\n| علی | `readFile` | ۴۲ |\n\n' +
  '| Method | Status |\n|---|---|\n| read | working |');
assert.match(r.html, /class="table-scroll"[^>]*dir="rtl"><table dir="rtl">/);
assert.match(r.html, /<th class="align-left">نام<\/th>/);
assert.match(r.html, /<th class="align-center">روش<\/th>/);
assert.match(r.html, /<th class="align-right">نتيجة<\/th>/);
assert.match(r.html, /<td class="align-center"><bdi dir="ltr"><code>readFile<\/code>/);
assert.match(r.html, /<table dir="ltr">/);
r = render('| نام | مقدار |\n| --- | --- |\n| long_english_api_identifier | another_english_api_identifier |');
assert.match(r.html, /<table dir="rtl">/, 'Persian headers determine column order in tables with technical values');

r = render('فرمول $x^2 + z_1$ در متن. \\(a+b\\).\n\n$$\\frac{1}{2}$$\n\n' +
  '\\[\n\\begin{matrix}a&b\\\\c&d\\end{matrix}\n\\]\n\n' +
  'Prices are $5 and $20. Escaped \\$5. Broken $\\notARealMacro{<b>}$ and $unclosed.\n\n' +
  '`$x$`\n\n```js\nconst template = "$foo$";\n```');
assert.strictEqual((r.html.match(/class="math-inline"/g) || []).length, 2);
assert.strictEqual((r.html.match(/class="math-display"/g) || []).length, 2);
assert.match(r.html, /<p dir="rtl">فرمول <span class="math-inline" dir="ltr">/);
assert.match(r.html, /class="katex-mathml"/);
assert.match(r.html, /Prices are \$5 and \$20\. Escaped \$5\./);
assert.match(r.html, /class="math-inline math-error"[^>]*><code>\\notARealMacro\{&lt;b&gt;\}<\/code>/);
assert.match(r.html, /\$unclosed/);
assert.match(r.html, /<code>\$x\$<\/code>/);
assert.match(r.html, /class="copy-code"/);
assert.match(r.html, /class="language-js"><span class="hljs-keyword">const<\/span>/);
assert.match(r.html, /\$foo\$/);
assert.doesNotMatch(render('Nested dollar pair $$x$ and $ x $.').html, /class="math-inline"/);
assert.strictEqual((render('\\(unmatched \\(x\\)').html.match(/class="math-inline"/g) || []).length, 1);
assert.doesNotMatch(render('$\\href{https://example.com}{title}$ $\\htmlStyle{color:red}{x}$').html,
  /href=|style="color:red/);

r = render('> [!NOTE]\n> شرح عربي للواجهة.\n>\n> > [!TIP]\n> > Useful example.\n\n' +
  '> [!WARNING]\n>\n> توجه کنید.\n\n# Fn1\n\nارجاع یک[^مرجع] و دو[^مرجع]. ~~حذف~~\n\n[^مرجع]: منبع فارسی');
assert.match(r.html, /<blockquote class="admonition admonition-note"[^>]*>\s*<p class="admonition-title"><strong>Note<\/strong>/);
assert.match(r.html, /class="admonition admonition-tip" dir="ltr"/);
assert.match(r.html, /class="admonition admonition-warning"/);
assert.doesNotMatch(r.html, /\[!(NOTE|TIP|WARNING)\]/);
assert.match(r.html, /href="#fn:1" id="fnref:1"/);
assert.match(r.html, /href="#fn:1" id="fnref:1:1"/);
assert.match(r.html, /href="#fnref:1:1" class="footnote-backref" aria-label="Back to footnote reference"/);
assert.match(r.html, /id="fn:1" class="footnote-item"/);
assert.match(r.html, /<s>حذف<\/s>/);

r = render('```mermaid\nflowchart LR\nA["<b>سلام</b>"] --> B\n```\n\n```text\n$$x$$\n```');
assert.match(r.html, /<figure class="diagram" dir="ltr"><pre class="diagram-source"><code>flowchart LR/);
assert.match(r.html, /&lt;b&gt;سلام&lt;\/b&gt;/);
assert.match(r.html, /class="language-text">\$\$x\$\$/);
assert.doesNotMatch(r.html, /class="math-/);

r = render('<img src="private.png" onload="return false">\n\n<svg><circle /></svg>\n\n' +
  '[command](command:workbench.example) [data](data:text/plain,hello) [external](https://example.com?a=1&b=2) ' +
  '[local](<../راهنما 1.md#آغاز>) [anchor](#example)');
assert.doesNotMatch(r.html, /<img|<svg|href="(?:command|data):/);
assert.match(r.html, /&lt;svg&gt;/);
assert.match(r.html, /href="https:\/\/example\.com\?a=1&amp;b=2"/);
assert.deepStrictEqual(r.links, ['https://example.com?a=1&b=2', '../%D8%B1%D8%A7%D9%87%D9%86%D9%85%D8%A7%201.md#%D8%A2%D8%BA%D8%A7%D8%B2']);

console.log('render tests passed');
