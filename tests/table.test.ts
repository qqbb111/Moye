import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdown, plainText, serializeTable, tableRows, TABLE_WITHOUT_HEADER, startOf, endOf } from '../src/markdown';
import { markdownStatistics } from '../shared/markdown-tools';
import { copybookTree } from '../src/copybook';

test('取消表头保留所有单元格、对齐和源码范围，统计及字帖不泄露标记', () => {
  const rows = [['甲标题', '乙标题'], ['**重点**', 'a\\|b'], ['', '尾行']];
  const normal = serializeTable(rows, ['center', 'right']);
  const hidden = serializeTable(rows, ['center', 'right'], false);
  assert.deepEqual(tableRows(hidden), rows);
  assert.equal(serializeTable(tableRows(hidden), ['center', 'right']), normal);
  const source = '前文\n\n' + hidden + '\n\n后文';
  const node = parseMarkdown(source).children![1];
  assert.equal(node.type, 'table'); assert.equal(node.header, false);
  assert.equal(source.slice(startOf(node), endOf(node)), hidden);
  assert.deepEqual(node.align, ['center', 'right']);
  assert.equal(plainText(node), plainText(parseMarkdown(normal)));
  assert.equal(markdownStatistics(hidden).words, markdownStatistics(normal).words);
  assert.equal(copybookTree(hidden).children![0].header, false);
});

test('表头标记只关联紧随的顶层表格，不误读代码和其他段落', () => {
  const table = '| 甲 |\n| --- |\n| 乙 |';
  const source = TABLE_WITHOUT_HEADER + '\n' + table + '\n\n正文\n\n' + table;
  const tables = parseMarkdown(source).children!.filter(node => node.type === 'table');
  assert.deepEqual(tables.map(node => node.header), [false, undefined]);
  const code = parseMarkdown('```md\n' + TABLE_WITHOUT_HEADER + '\n' + table + '\n```').children![0];
  assert.equal(code.type, 'code'); assert.equal(code.header, undefined);
  const separated = parseMarkdown(TABLE_WITHOUT_HEADER + '\n\n正文\n\n' + table);
  assert.equal(separated.children!.at(-1)!.header, undefined);
});
