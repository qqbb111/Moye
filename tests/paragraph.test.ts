import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editParagraph, parseMarkdown } from '../src/markdown';

test('段落局部解析与全文解析一致，原始语法树和后续节点位置不受污染', () => {
  for (const suffix of ['', '\n\n## 后续\n\n- 清单\n- 下一项\n\n代码 `a`\n']) {
    const source = '# 标题\n\n第一段。\n\n普通 **加粗** 和 `code`' + suffix;
    for (const [match, replacement] of [['粗', '粗体'], ['code', 'abc'], ['加粗', ''], ['普通', '普🙂'], ['`code`', '中文 --> 文字'], ['和', '及']]) {
      const before = parseMarkdown(source);
      const from = source.indexOf(match) + (match === '普通' ? 1 : 0);
      const to = source.indexOf(match) + match.length;
      const next = source.slice(0, from) + replacement + source.slice(to);
      assert.deepEqual(editParagraph(before, next, from, to, from + replacement.length), parseMarkdown(next));
      assert.deepEqual(before, parseMarkdown(source));
    }
  }
});

test('跨段、列表、引用定义、换行及有歧义的行首交回全文解析', () => {
  for (const source of ['第一行\n正文', '- 正文', '> 正文', '正文\n\n[图]: a.png', '正文\n---', '|正文|\n|---|', '## 正文']) {
    const offset = source.indexOf('文');
    assert.equal(editParagraph(parseMarkdown(source), source.replace('文', '文稿'), offset, offset + 1, offset + 2), undefined);
  }
  assert.equal(editParagraph(parseMarkdown('正文'), '正\n文', 1, 1, 2), undefined);
  assert.equal(editParagraph(parseMarkdown('正文'), '# 正文', 0, 0, 2), undefined);
});
