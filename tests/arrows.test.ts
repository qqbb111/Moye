import { test } from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';
import { ARROWS, arrowLatex, type ArrowSymbol } from '../src/arrows';
import { parseMarkdown, plainText, walk, startOf, endOf, type MarkdownNode } from '../src/markdown';
import { markdownStatistics, tidyChineseMarkdown } from '../shared/markdown-tools';
import { copybookTree } from '../src/copybook';

function arrows(source: string) {
  const found: MarkdownNode[] = []; walk(parseMarkdown(source), node => { if (node.type === 'inlineArrow') found.push(node); }); return found;
}
test('箭头简写覆盖方向、双线和反向双箭头，上下文字及源码范围保持准确', () => {
  for (const symbol of Object.keys(ARROWS) as ArrowSymbol[]) {
    for (const labels of ['', '{上方}', '{}{下方}', '{上方}{下方}']) {
      const source = `甲${symbol}${labels}乙`, [node] = arrows(source);
      assert.ok(node); assert.equal(arrows(source).length, 1); assert.equal(node.arrow!.symbol, symbol);
      assert.equal(source.slice(startOf(node), endOf(node)), symbol + labels);
      assert.equal(node.arrow!.above, labels.startsWith('{上方}') ? '上方' : '');
      assert.equal(node.arrow!.below, labels.includes('{下方}') ? '下方' : '');
      const html = katex.renderToString(arrowLatex(node.arrow!), { throwOnError: true, strict: 'ignore', trust: false });
      assert.match(html, /<math /); assert.equal(html.includes('katex-error'), false);
    }
  }
});
test('箭头文字按普通文字解析，允许嵌套和转义花括号，不执行 HTML 或 LaTeX', () => {
  const source = String.raw`-->{集合{x}与\{y\}}{C++ & 100% _x $y$ \href{url}{恶意} <img src=x>}`;
  const [node] = arrows(source); assert.equal(node.arrow!.above, '集合{x}与{y}');
  assert.equal(node.arrow!.below, String.raw`C++ & 100% _x $y$ \href{url}{恶意} <img src=x>`);
  const html = katex.renderToString(arrowLatex(node.arrow!), { throwOnError: true, strict: 'ignore', trust: false });
  assert.equal(html.includes('<img'), false); assert.equal(html.includes('<a '), false);
  assert.equal(tidyChineseMarkdown(source).length, 0);
  const table = '| 路径 |\n| --- |\n| -->{a\\|b}{下方} |';
  assert.equal(arrows(table)[0].arrow!.above, 'a|b');
});
test('未完成语法、转义、代码、公式、HTML 和链接目标不会被箭头识别吞掉', () => {
  for (const source of ['-->{未完成', '-->{上方}{未完成', '-->{跨\n行}', '---->', '====>', '/===/', '\\-->', '\\<==>', '\\/==/', '`-->{代码}`', '```txt\n<==>{代码}\n```', '$-->{公式}$', '<!-- -->{注释} -->', '<div>-->{HTML}</div>', '[链接](https://example.com/==/path)', 'https://example.com/a/==/b']) {
    assert.equal(arrows(source).length, 0, source);
  }
  const source = '-->{' + '字'.repeat(3000); assert.equal(arrows(source).length, 0); assert.equal(plainText(parseMarkdown(source)), source);
  assert.equal(arrows('**重点-->{上}{下}**')[0].arrow!.above, '上');
  assert.equal(arrows('- 步骤-->{条件}\n\n> /==/{正}{反}').length, 2);
});
test('箭头统计、标题与字帖保留标注，局部选择不带出未选中的文字', () => {
  const source = '甲-->{上方}{下方}乙';
  assert.equal(plainText(parseMarkdown(source)), '甲上方 → 下方乙');
  assert.equal(markdownStatistics(source).words, 6);
  assert.equal(copybookTree(source).children![0].children![1].type, 'inlineArrow');
  const start = source.indexOf('上方'); assert.equal(plainText(copybookTree(source, { from: start, to: start + 2 })), '上方');
  const long = arrows('-->{' + '长标注'.repeat(20) + '}{条件}')[0];
  assert.match(arrowLatex(long.arrow!), /\\substack/);
  assert.doesNotThrow(() => katex.renderToString(arrowLatex(long.arrow!), { throwOnError: true, strict: 'ignore' }));
});
