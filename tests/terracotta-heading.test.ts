import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headings, parseMarkdown, plainText, type MarkdownNode } from '../src/markdown';
import { markdownStatistics } from '../shared/markdown-tools';
import { sectionHeadingChildren, sectionHeadingPresentation } from '../src/terracotta-heading';

const heading = (source: string) => parseMarkdown(source).children![0];
const collect = (nodes: MarkdownNode[], type: string): MarkdownNode[] => nodes.flatMap(node => [...(node.type === type ? [node] : []), ...collect(node.children ?? [], type)]);

test('普通技术标题与英文尾部均保持主标题语义，不按语言或大小写猜测副题', () => {
  for (const text of [
    '2. 为什么 waitpid 暂时拿不到 RE', '数据库 SQL', '现代 C++', '项目经历 Research Notes',
    'Experience & Research', '使用 C++ 开发桌面软件', '面向 Web 的编辑器', '中文English', '项目经历 2026',
  ]) {
    const result = sectionHeadingPresentation(heading('## ' + text))!;
    assert.deepEqual(result.subtitles, [], text); assert.deepEqual(result.markers, [], text);
  }
});

test('明确 small 保留副题范围及内部加粗和链接，不改写源节点', () => {
  const source = '## **项目**经历 <small>[Research](https://example.com) &amp; **Development**</small> ##';
  const node = heading(source), before = JSON.stringify(node);
  const result = sectionHeadingPresentation(node)!;
  assert.equal(source.slice(result.title.from, result.title.to), '**项目**经历 <small>[Research](https://example.com) &amp; **Development**</small>');
  assert.deepEqual(result.subtitles.map(range => source.slice(range.from, range.to)), ['[Research](https://example.com) &amp; **Development**']);
  assert.deepEqual(result.markers.map(range => source.slice(range.from, range.to)), ['<small>', '</small>']);
  const children = sectionHeadingChildren(node);
  const subtitle = collect(children, 'sectionSubtitle')[0];
  assert.equal(plainText(subtitle), 'Research & Development');
  assert.equal(collect(subtitle.children!, 'link')[0].url, 'https://example.com');
  assert.equal(plainText(collect(subtitle.children!, 'strong')[0]), 'Development');
  assert.equal(JSON.stringify(node), before);
});

test('未闭合、带属性、自闭合、转义和行内代码中的 small 均不触发副题或吞掉字面内容', () => {
  for (const text of [
    '标题 <small>Research', '标题 Research</small>', '标题 <small class="hint">Research</small>',
    '标题 <small >Research</small>', '标题 <small/>Research</small>',
    '标题 \\<small>Research\\</small>', '标题 `<small>Research</small>`',
  ]) {
    const node = heading('## ' + text), result = sectionHeadingPresentation(node)!;
    assert.deepEqual(result.subtitles, [], text); assert.deepEqual(result.markers, [], text);
    const children = sectionHeadingChildren(node);
    assert.equal(collect(children, 'sectionSubtitle').length, 0, text);
    assert.equal(plainText({ type: 'root', children }), plainText(node), text);
  }
});

test('Setext、多段显式说明和嵌套格式沿用同一配对，嵌套 small 只降一级', () => {
  const source = '项目经历\n使用 C++ <small>Research\nNotes</small>\n---';
  const result = sectionHeadingPresentation(heading(source))!;
  assert.equal(source.slice(result.title.from, result.title.to), '项目经历\n使用 C++ <small>Research\nNotes</small>');
  assert.equal(source.slice(result.subtitles[0].from, result.subtitles[0].to), 'Research\nNotes');
  for (const source of ['## 标题 **<small>Research</small>**', '## 标题 <small>Research <small>Notes</small></small>']) {
    const node = heading(source);
    assert.equal(sectionHeadingPresentation(node)!.subtitles.length, 1);
    assert.equal(collect(sectionHeadingChildren(node), 'sectionSubtitle').length, 1);
  }
  const multiple = '## 标题 <small>RE</small> 与 <small>中文说明</small>';
  assert.deepEqual(sectionHeadingPresentation(heading(multiple))!.subtitles.map(range => multiple.slice(range.from, range.to)), ['RE', '中文说明']);
  assert.equal(sectionHeadingPresentation(heading('# 标题 <small>Note</small>')), undefined);
  assert.equal(sectionHeadingPresentation(heading('##')), undefined);
});

test('明确说明里的转义与实体直接使用源码边界，空说明不产生零长装饰', () => {
  const source = '## 研究 <small>&#82;esearch \\& Development &amp;</small>';
  const result = sectionHeadingPresentation(heading(source))!;
  assert.equal(source.slice(result.subtitles[0].from, result.subtitles[0].to), '&#82;esearch \\& Development &amp;');
  assert.equal(plainText(collect(sectionHeadingChildren(heading(source)), 'sectionSubtitle')[0]), 'Research & Development &');
  const empty = sectionHeadingPresentation(heading('## 研究 <small></small>'))!;
  assert.deepEqual(empty.subtitles, []); assert.equal(empty.markers.length, 2);
});

test('大纲和正文统计排除有效 small 标签，保留实际说明文字', () => {
  const source = '## 项目经历 <small>Research &amp; **Development**</small>';
  assert.equal(headings(source)[0].text, '项目经历 Research & Development');
  assert.equal(headings(source)[0].slug, '项目经历-research-development');
  assert.deepEqual(markdownStatistics(source), markdownStatistics('## 项目经历 Research &amp; **Development**'));
  assert.equal(headings('## 标题 <small>未完成')[0].text, '标题 <small>未完成');
  assert.equal(headings('## 标题 `<small>Code</small>`')[0].text, '标题 <small>Code</small>');
});
