import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copybookTree } from '../src/copybook';
import { plainText, walk } from '../src/markdown';
import { copybookPreferences, optionsFromPreferences, printPreferences, validatePrintOptions } from '../shared/print';
import { copybookFontChoices, normalizeCopybookFont } from '../shared/copybook-fonts';

test('字帖选择裁剪完整语法树，不泄露加粗标记或范围外文字', () => {
  const source = '# 操作系统\n\n甲**虚拟内存**乙\n\n后面的内容';
  const from = source.indexOf('拟'), to = source.indexOf('存') + 1;
  assert.equal(plainText(copybookTree(source, { from, to })), '拟内存');
  assert.equal(plainText(copybookTree(source, { from: 0, to: 0 })), '');
  const list = '3. 第一项\n4. 第二项\n5. 第三项';
  const selected = copybookTree(list, { from: list.indexOf('第二'), to: list.length });
  assert.equal(selected.children?.[0].start, 4);
  assert.equal(plainText(selected), '第二项第三项');
  const highlighted = '甲==虚拟内存==乙';
  assert.equal(plainText(copybookTree(highlighted, { from: 4, to: 9 })), '拟内存');
  const html = '<div>私密前文，仅导出这里，私密后文</div>';
  const begin = html.indexOf('仅导出这里');
  assert.equal(plainText(copybookTree(html, { from: begin, to: begin + 5 })), '仅导出这里');
});
test('局部代码保留语言，局部公式与表格转为选中文字', () => {
  const source = '```cpp\nint value = 42;\nreturn value;\n```\n\n$$\na+b=c\n$$\n\n| 名称 | 描述 |\n| --- | --- |\n| 内存 | 隔离 |';
  const cut = (text: string) => { const from = source.indexOf(text); return copybookTree(source, { from, to: from + text.length }); };
  assert.equal(cut('return value;').children?.[0].type, 'code');
  assert.equal(cut('return value;').children?.[0].lang, 'cpp');
  assert.equal(plainText(cut('return value;')), 'return value;');
  assert.equal(cut('a+b').children?.[0].type, 'paragraph');
  assert.equal(plainText(cut('隔离')), '隔离');
  const types: string[] = []; walk(copybookTree(source), node => types.push(node.type));
  for (const type of ['code', 'math', 'table']) assert.ok(types.includes(type));
  const nested = '1. 说明\n\n   ```cpp\n   int value = 42;\n   return value;\n   ```';
  const from = nested.indexOf('return');
  assert.equal(plainText(copybookTree(nested, { from, to: from + 'return value;'.length })), 'return value;');
  const reference = '![知识示意图][diagram]\n\n[diagram]: ./知识点.png';
  const image = copybookTree(reference, { from: 0, to: reference.indexOf('\n') }).children?.[0].children?.[0];
  assert.equal(image?.type, 'image'); assert.equal(image?.url, './知识点.png');
});
test('字帖参数校验与普通打印偏好独立，旧配置保持原默认值', () => {
  const old = optionsFromPreferences();
  const prefs = printPreferences({ copybook: { font: '华文行楷', fontPt: 22, ink: 'dark' } });
  assert.deepEqual(optionsFromPreferences(prefs), old);
  assert.deepEqual(copybookPreferences(), { font: 'Moye WenKai', fontPt: 18, ink: 'medium' });
  const valid = { ...old, lineNumbers: false, copybook: prefs.copybook! };
  assert.deepEqual(validatePrintOptions(valid), valid);
  for (const patch of [{ font: '' }, { font: 'bad\nfont' }, { fontPt: 13 }, { fontPt: 18.5 }, { fontPt: Infinity }, { ink: 'blue' }]) assert.throws(() => validatePrintOptions({ ...valid, copybook: { ...valid.copybook, ...patch } }));
  assert.throws(() => validatePrintOptions({ ...valid, layout: 'landscape-two-column' }));
  assert.deepEqual(validatePrintOptions({ ...valid, copybook: { ...valid.copybook, latinFont: 'Segoe Print' } }).copybook?.latinFont, 'Segoe Print');
  for (const latinFont of ['', 'bad\nfont', 1, null]) assert.throws(() => validatePrintOptions({ ...valid, copybook: { ...valid.copybook, latinFont } }));
});

test('中英文练字字体按用途精简，系统文楷旧设置合并到内置字体', () => {
  const installed = ['微软雅黑', '爱奇艺黑体', 'Arial', '华文行楷', 'STXingkai', '霞鹜文楷', 'Segoe Print', 'Ink Free'];
  assert.deepEqual(copybookFontChoices('chinese', installed).map(font => font.value), ['Moye WenKai', '华文行楷']);
  assert.deepEqual(copybookFontChoices('latin', installed).map(font => font.value), ['Moye Handwriting', 'Moye Letter Script', '']);
  assert.equal(normalizeCopybookFont('霞鹜文楷'), 'Moye WenKai');
  assert.equal(copybookFontChoices('chinese', []).length, 1);
});


test('预览选区按 PDF 全文顺序映射，跨段、重复内容、转义和连字不会串选', async () => {
  const { mapCopybookSelection } = await import('../src/copybook-selection');
  const source = '# 标题\n\n甲**重复内容**乙\n\n第二段\n\n甲**重复内容**丙\n\nA &amp; B office 𠮷';
  const text = '标题甲重复内容乙第二段甲重复内容丙A & B ofﬁce 𠮷';
  const map = mapCopybookSelection(source, text);
  const from = text.lastIndexOf('重复内容'), to = text.indexOf('丙') + 1;
  assert.equal(plainText(copybookTree(source, map(from, to))), '重复内容丙');
  assert.equal(plainText(copybookTree(source, map(text.indexOf('内容'), text.indexOf('第二段') + 3))), '内容乙第二段');
  assert.equal(plainText(copybookTree(source, map(text.indexOf('A &'), text.length))), 'A & B office 𠮷');
  const scope = { from: source.lastIndexOf('重复内容'), to: source.indexOf('丙') + 1 };
  assert.deepEqual(mapCopybookSelection(source, '重复内容丙', scope)(0, 5), scope);
  assert.equal(map(0, 0), undefined);
});

test('预览完整代码和表格仍保留结构，代码局部选择不扩大到整块', async () => {
  const { mapCopybookSelection } = await import('../src/copybook-selection');
  const source = '```cpp\nint a = 1;\nreturn a;\n```\n\n| 名称 | 描述 |\n| --- | --- |\n| 内存 | 隔离 |';
  const text = 'int a = 1;return a;名称描述内存隔离', map = mapCopybookSelection(source, text);
  assert.equal(copybookTree(source, map(0, 19)).children?.[0].type, 'code');
  assert.equal(plainText(copybookTree(source, map(10, 19))), 'return a;');
  assert.equal(copybookTree(source, map(19, text.length)).children?.[0].type, 'table');
});
