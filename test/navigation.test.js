'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fold, matchOffsets, outlineTree } = require('../media/navigation');

test('folds English, Persian and Arabic without losing text range offsets', () => {
  const text = '🚀 API   كِتاب ۵ و ٥';
  const folded = fold(text, true);
  assert.equal(folded.text, '🚀 api کتاب 5 و 5');
  const [a, b] = matchOffsets(folded, fold('كتاب 5').text)[0];
  assert.equal(text.slice(a, b), 'كِتاب ۵');
  assert.equal(fold('مي‌رود').text, 'میرود');
  assert.deepEqual(matchOffsets(fold('API API', true), 'api'), [[0, 3], [4, 7]]);
  assert.deepEqual(matchOffsets(folded, ''), []);
});

test('builds hierarchy across skipped levels and duplicate titles', () => {
  const tree = outlineTree([
    { level: 2, id: 'عنوان', text: 'عنوان' },
    { level: 5, id: 'api', text: 'API' },
    { level: 3, id: 'api-1', text: 'API' },
    { level: 2, id: 'عنوان-1', text: 'عنوان' },
  ]);
  assert.deepEqual(tree.map((item) => item.id), ['عنوان', 'عنوان-1']);
  assert.deepEqual(tree[0].children.map((item) => item.id), ['api', 'api-1']);
});
