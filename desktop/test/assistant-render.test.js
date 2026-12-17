const test = require('node:test');
const assert = require('node:assert/strict');
const { markdown } = require('../../web/common/assistant.js');

test('不完整表格按文本显示，完整表格仍能渲染', () => {
  assert.equal(markdown('| 商品 | 数量 |'), '<p>| 商品 | 数量 |</p>');
  assert.match(markdown('| <商品'), /&lt;商品/);
  assert.match(markdown('| 商品 |\n| --- |\n| 纸杯 |'), /<td>纸杯<\/td>/);
});
