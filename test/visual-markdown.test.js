'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { buildSync } = require('esbuild');

const bundle = buildSync({
  entryPoints: [path.join(__dirname, '../media/visual-markdown.js')],
  bundle: true, platform: 'node', format: 'cjs', write: false,
}).outputFiles[0].text;
const fixture = { exports: {} };
new Function('module', 'exports', bundle)(fixture, fixture.exports);
const {
  estimateVisualJsonSize, inspectBlockChange, originalCells, preservesBlockNeighbors,
  schema, sourceBlocks, serializeMarkdown, withinVisualBudget,
} = fixture.exports;

const paragraph = (...children) => schema.nodes.paragraph.create(null, children);
const document = (...children) => schema.nodes.doc.createChecked(null, children);
const model = (source) => sourceBlocks(source)[0].doc;
function assertRoundTrip(expected) {
  const markdown = serializeMarkdown(expected);
  const actual = document(...sourceBlocks(markdown).flatMap((block) => {
    assert.ok(block.doc, markdown);
    return block.doc.content.content;
  }));
  assert.deepEqual(actual.toJSON(), expected.toJSON(), markdown);
}

test('table changes preserve inline code, escaped pipes, link and image targets and titles', () => {
  const raw = '| A | B |\n| --- | --- |\n| `a\\|b` [url](<./a\\|b.md> "x\\|y") ![a\\|b](<./pic%7C.png> "c\\|d") | keep |';
  const table = model(raw).firstChild;
  const row = table.lastChild;
  const right = row.lastChild.type.create(row.lastChild.attrs, paragraph(schema.text('عوض\u200cشده 🙂')));
  const edited = table.copy(table.content.replaceChild(1, row.copy(row.content.replaceChild(1, right))));
  assertRoundTrip(document(edited));
  const kept = serializeMarkdown(document(edited), originalCells(raw, model(raw)));
  assert.ok(kept.includes(raw.split('\n')[2].split(' | keep')[0]));
});

test('intraword, adjacent and nested marks round-trip with Persian and backticks', () => {
  const { em, strong, strike, code } = schema.marks;
  assertRoundTrip(document(paragraph(
    schema.text('foo'), schema.text('bar', [em.create()]), schema.text('foo'),
    schema.text('  '), schema.text('بولد', [strong.create()]), schema.text(', '),
    schema.text('ایتالیک\u200c🙂', [em.create(), strike.create()]), schema.text(' '),
    schema.text('a`b', [code.create()]),
  )));
  assertRoundTrip(model('**bold _inner_**~~strike~~ *italic*'));
});

test('a multiline or multi-paragraph cell never silently loses content', () => {
  const table = model('| A | B |\n| --- | --- |\n| left | right |').firstChild;
  const row = table.lastChild;
  const cell = row.firstChild;
  for (const contents of [
    [paragraph(schema.text('line'), schema.nodes.hard_break.create(), schema.text('two'))],
    [paragraph(schema.text('one')), paragraph(schema.text('two'))],
  ]) {
    const edited = table.copy(table.content.replaceChild(1, row.copy(row.content.replaceChild(0, cell.type.create(cell.attrs, contents)))));
    assert.throws(() => serializeMarkdown(document(edited)), /represent|cell/i);
  }
});

test('lists, breaks, code and mixed-direction text retain their model', () => {
  for (const source of [
    '3. first\n4. second',
    '- item\n  - nested',
    '- [x] انجام\u200cشد\n- [ ] العربية 🙂',
    'first  \nsecond\nthird',
    '~~~js\nconst marker = "```";\n~~~',
  ]) assertRoundTrip(model(source));
});

test('entire-document Visual size and block budgets return an untruncated fallback', () => {
  assert.equal(sourceBlocks('بند 🙂\n\n'.repeat(1000)), null);
  assert.equal(sourceBlocks('```mermaid\n' + 'a'.repeat(150_000) + '\n```'), null);
});

test('representable Markdown in isolation cannot silently join an unrelated list or heading', () => {
  assert.equal(preservesBlockNeighbors('', 'paragraph', '- new item', '\n\n- existing item', true), false);
  assert.equal(preservesBlockNeighbors('', '# heading', 'paragraph', '\nnext', true), false);
  assert.equal(preservesBlockNeighbors('', '# heading', 'paragraph\n', '\nnext', true), true);
});

test('in-session budget helpers enforce exact block, line, and pre-serialization recovery bounds', () => {
  const exact512 = Array.from({ length: 512 }, (_, i) => `P${i}`).join('\n\n');
  assert.deepEqual(withinVisualBudget(exact512), { blocks: 512, lines: 1023 });
  assert.equal(withinVisualBudget(exact512 + '\n\nP512'), null);

  const exact8192Lines = '```\n' + 'a\n'.repeat(8190) + '```';
  assert.deepEqual(withinVisualBudget(exact8192Lines), { blocks: 1, lines: 8192 });
  assert.equal(withinVisualBudget('```\n' + 'a\n'.repeat(8191) + '```'), null);

  assert.deepEqual(inspectBlockChange('', 'Alpha', 'Alpha\n\nBeta', '', true), { oldBlocks: 1, newBlocks: 2 });
  assert.deepEqual(inspectBlockChange('Last', '', '\n\nAppended', '', false), { oldBlocks: 0, newBlocks: 1 });

  const manyParagraphs = document(...Array.from({ length: 4200 }, () => paragraph(schema.text('x'))));
  assert.equal(estimateVisualJsonSize(manyParagraphs, ''), Infinity);
  const smallDoc = document(paragraph(schema.text('hello "world"')));
  assert.ok(estimateVisualJsonSize(smallDoc, 'hello') < 256);
});
