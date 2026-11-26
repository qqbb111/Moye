import { test as base, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import electronPath from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const test = base.extend<{ desktop: { application: ElectronApplication; page: Page; directory: string } }>({
  desktop: async ({}, use) => {
    const root = await fs.realpath('.'), staging = path.join(root, '.test-data');
    await fs.mkdir(staging, { recursive: true });
    if (await fs.realpath(staging) !== staging) throw new Error('Unexpected staging path');
    const directory = await fs.mkdtemp(path.join(staging, 'copybook-'));
    const env: NodeJS.ProcessEnv = { ...process.env, MOYE_USER_DATA: path.join(directory, 'profile'), MOYE_TEST: '1' }; delete env.ELECTRON_RUN_AS_NODE;
    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({ executablePath: process.env.MOYE_TEST_EXE ?? electronPath as unknown as string, args: process.env.MOYE_TEST_EXE ? [] : ['.'], cwd: root, env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) });
      const page = await application.firstWindow();
      await page.locator('.editor-slot:not([hidden]) .markdown-editor, #empty:not([hidden])').first().waitFor();
      if (!await page.locator('.editor-slot:not([hidden]) .markdown-editor').count()) await page.evaluate(() => window.moye.newDocument());
      await page.locator('.editor-slot:not([hidden]) .markdown-editor').waitFor();
      const native = await application.browserWindow(page); await native.evaluate(window => { window.setBounds({ width: 1200, height: 900 }); window.show(); window.focus(); });
      await use({ application, page, directory });
    } finally {
      try { await application?.close(); } finally {
        if (await fs.realpath(directory) !== directory || path.dirname(directory) !== staging) throw new Error('Staging path changed');
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  },
});
async function execute(page: Page, command: string) {
  if (command === 'export-copybook') { await page.getByRole('button', { name: '文件', exact: true }).click(); await page.getByRole('menuitem', { name: '导出字帖…', exact: true }).click(); }
  else await page.evaluate(command => (window as any).__editor.execute(command), command);
}
async function setContent(page: Page, source: string) { await page.evaluate(source => (window as any).__editor.setContent(source), source); }
async function ready(page: Page) { await expect.poll(async () => await page.locator('#print-save').isEnabled() ? 'ready' : await page.locator('#print-status').textContent() || 'loading', { timeout: 30000 }).toBe('ready'); await expect(page.locator('#print-pages canvas[data-ready=true]').first()).toBeVisible(); }
async function preview(application: ElectronApplication, page: Page) {
  const token = await page.locator('#print-preview').getAttribute('data-preview-id');
  return application.evaluate((_electron, token) => { const api = (globalThis as any).__moyeTest, pdf = api.pdfPreviews.get([...api.windows.keys()][0], token); return { bytes: [...pdf.bytes], options: pdf.options }; }, token);
}
async function pdfText(bytes: number[]) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const job = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  try {
    const pdf = await job.promise, pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) pages.push((await (await pdf.getPage(i)).getTextContent()).items.map(item => 'str' in item && item.transform[5] > 30 ? item.str : '').join(''));
    return pages;
  } finally { await job.destroy(); }
}
test('字帖实际 PDF 保留知识内容、横线和参考块，字体设置保存后独立恢复', async ({ desktop: { application, page, directory } }, info) => {
  test.setTimeout(120000);
  const source = '# 虚拟内存与进程隔离\n\n每个进程拥有独立的虚拟地址空间。页表记录虚拟页与物理页的映射关系。\n\n- 缺页异常由操作系统处理，CPU 随后继续执行。\n- **理解原理**，再结合实例验证。\n\n```cpp\nint value = 42;\nreturn value;\n```\n\n地址转换公式：$a+b=c$。\n\n$$\nx^2+y^2=z^2\n$$\n\n| 概念 | 作用 |\n| --- | --- |\n| 页表 | 地址映射 |\n| 权限 | 访问控制 |\n\n' + '缓存提高访问效率，但并不改变程序可见的结果。\n\n'.repeat(30) + '末尾验证内容𠮷。';
  await setContent(page, source);
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出字帖…', exact: true }).click();
  await ready(page);
  await expect(page.getByRole('dialog', { name: '字帖预览', exact: true })).toBeVisible();
  await expect(page.locator('#print-standard-settings')).toBeHidden();
  const initial = await preview(application, page);
  expect(initial.options.copybook).toEqual({ font: 'Moye WenKai', latinFont: 'Moye Handwriting', fontPt: 18, ink: 'medium' });
  const text = (await pdfText(initial.bytes)).join('');
  for (const phrase of ['虚拟内存与进程隔离', 'return value;', '地址映射', '末尾验证内容𠮷']) expect(text).toContain(phrase);
  expect(text.match(/缓存提高访问效率/g)?.length).toBe(30);
  await fs.writeFile(info.outputPath('wenkai.pdf'), Buffer.from(initial.bytes));
  await page.screenshot({ path: info.outputPath('wenkai.png') });
  // 通过实际文件菜单和普通下拉框验证系统练字字体。
  const fonts = await page.evaluate(async () => (await window.moye.listSystemFonts()).fonts);
  expect(fonts.length).toBeGreaterThan(0);
  const family = fonts.includes('华文行楷') ? '华文行楷' : fonts.includes('楷体') ? '楷体' : 'Moye WenKai';
  await page.locator('#copybook-family').selectOption(family);
  await page.locator('#copybook-size').fill('20'); await page.locator('#copybook-ink').selectOption('dark'); await ready(page);
  const selected = await preview(application, page); expect(selected.options.copybook.font).toBe(family);
  await fs.writeFile(info.outputPath('xingkai.pdf'), Buffer.from(selected.bytes));
  await page.screenshot({ path: info.outputPath('xingkai.png') });
  const destination = path.join(directory, '字帖.pdf');
  await application.evaluate(({ dialog }, destination) => { (dialog as any).showSaveDialog = async (_window: any, options: any) => { (globalThis as any).__copybookSaveName = options.defaultPath; return { canceled: false, filePath: destination }; }; }, destination);
  await page.locator('#print-save').click(); await expect(page.locator('#print-preview')).not.toBeVisible();
  expect(Buffer.from(await fs.readFile(destination)).equals(Buffer.from(selected.bytes))).toBe(true);
  expect(await application.evaluate(() => (globalThis as any).__copybookSaveName)).toMatch(/-字帖\.pdf$/);
  await execute(page, 'export-pdf'); await ready(page); await expect(page.locator('#print-font')).toHaveValue('10'); await expect(page.locator('#print-lines')).toBeChecked();
  await page.keyboard.press('Escape'); await execute(page, 'export-copybook'); await ready(page);
  await expect(page.locator('#copybook-family')).toHaveValue(family); await expect(page.locator('#copybook-size')).toHaveValue('20');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as any).__editor.content())).toBe(source);
});

test('字帖选区快照、空内容、字体故障和快速切换不会保存错误结果', async ({ desktop: { application, page } }, info) => {
  test.setTimeout(120000);
  await setContent(page, '甲**虚拟内存**乙\n\n不应出现在选区中');
  await page.evaluate(() => { const view = (window as any).__editor.active().view; view.dispatch({ selection: { anchor: 4, head: 7 } }); view.focus(); });
  await execute(page, 'export-copybook'); await ready(page); await expect(page.locator('#copybook-scope')).toHaveValue('selection');
  const result = await preview(application, page); await fs.writeFile(info.outputPath('selection.pdf'), Buffer.from(result.bytes));
  const selectedText = (await pdfText(result.bytes)).join(''); expect(selectedText).toContain('拟内存'); expect(selectedText).not.toContain('不应出现在');
  await setContent(page, '完全更新的文档'); await expect(page.locator('#print-stale')).toContainText('选区快照'); await expect(page.locator('#print-refresh')).toBeHidden();
  await page.locator('#copybook-scope').selectOption('document'); await page.locator('#print-refresh').click(); await ready(page);
  await page.locator('#copybook-size').fill('13'); await expect(page.locator('#print-save')).toBeDisabled(); await expect(page.locator('#print-status')).toContainText('14–28');
  await page.locator('#copybook-size').fill('16'); await page.locator('#copybook-size').fill('28'); await page.locator('#copybook-size').fill('18'); await ready(page);
  expect((await preview(application, page)).options.copybook.fontPt).toBe(18);
  await page.locator('#copybook-family').click(); await page.keyboard.press('Escape'); await expect.poll(() => page.locator('#copybook-family').evaluate(element => element.matches(':open'))).toBe(false); await expect(page.locator('#print-preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await setContent(page, ''); await execute(page, 'export-copybook'); await expect(page.locator('#print-status')).toContainText('没有可导出'); await expect(page.locator('#print-save')).toBeDisabled();
  await page.keyboard.press('Escape');
  await application.evaluate(({ ipcMain }) => { ipcMain.removeHandler('fonts:list'); ipcMain.handle('fonts:list', () => ({ fonts: [], message: '字体读取测试失败' })); });
  await setContent(page, '字体读取失败时，内置文楷仍然可用。'); await execute(page, 'export-copybook'); await ready(page);
  await expect(page.locator('#copybook-font-picker .copybook-font-notice')).toContainText('字体读取测试失败');
  await expect(page.locator('#copybook-family option')).toHaveCount(1); await expect(page.locator('#copybook-family')).toHaveValue('Moye WenKai');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.moye.updatePreferences({ print: { layout: 'portrait', color: 'mono', lineNumbers: true, fonts: { portrait: 10, 'landscape-two-column': 9 }, copybook: { font: '缺失的测试字体', fontPt: 18, ink: 'medium' } } }));
  await execute(page, 'export-copybook'); await expect(page.locator('#print-save')).toBeDisabled(); await expect(page.locator('#print-status')).toContainText('所选字体');
});

test('字帖嵌入编辑区准确取选区，关闭后恢复焦点', async ({ desktop: { application, page } }) => {
  test.setTimeout(90000);
  await setContent(page, '前文不应出现\n\n```cpp\nint selected = 7;\nreturn selected;\n```\n\n后文不应出现');
  const code = page.locator('.md-code .cm-content'); await code.click(); await page.keyboard.press('Control+Home'); await page.keyboard.press('Shift+End');
  await execute(page, 'export-copybook'); await ready(page);
  let text = (await pdfText((await preview(application, page)).bytes)).join('');
  expect(text).toContain('int selected = 7;'); expect(text).not.toContain('return selected'); expect(text).not.toContain('前文不应');
  await page.keyboard.press('Escape'); await expect(code).toBeFocused();
  await setContent(page, '| 名称 | 描述 |\n| --- | --- |\n| 页表 | 地址映射 |');
  const cell = page.locator('.md-table td').filter({ hasText: '地址映射' }); await cell.click();
  await cell.evaluate(element => { const selection = window.getSelection()!; selection.setBaseAndExtent(element.firstChild!, 1, element.firstChild!, 3); });
  await execute(page, 'export-copybook'); await ready(page);
  text = (await pdfText((await preview(application, page)).bytes)).join(''); expect(text).toContain('址映'); expect(text).not.toContain('页表');
  await page.keyboard.press('Escape'); await expect(cell).toBeFocused();
  await setContent(page, '$$\na+b=c\n$$');
  await page.locator('.md-math').hover(); const math = page.locator('.md-math textarea'); await math.focus(); await math.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(0, 3));
  await execute(page, 'export-copybook'); await ready(page);
  text = (await pdfText((await preview(application, page)).bytes)).join(''); expect(text).toContain('a+b'); expect(text).not.toContain('=c');
  await page.keyboard.press('Escape'); await expect(math).toBeFocused();
});

test('字帖长段落逐行分页，主题和缩放下控件可用', async ({ desktop: { application, page } }, info) => {
  test.setTimeout(120000);
  const phrase = '进程隔离保护独立地址空间，线程共享进程资源。';
  await setContent(page, '# 长段落\n\n' + phrase.repeat(100) + '段落结束。\n\n![示例](data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDAiIGhlaWdodD0iNDAiPjxyZWN0IHdpZHRoPSIxMDAiIGhlaWdodD0iNDAiIGZpbGw9IiM4ODgiLz48L3N2Zz4=)');
  await execute(page, 'export-copybook'); await ready(page);
  const pdf = await preview(application, page), pages = await pdfText(pdf.bytes);
  await fs.writeFile(info.outputPath('long-paragraph.pdf'), Buffer.from(pdf.bytes));
  expect(pages.length).toBeGreaterThan(2); expect(pages.join('').match(/进程隔离保护独立地址空间/g)?.length).toBe(100); expect(pages.join('')).toContain('段落结束。');
  const native = await application.browserWindow(page);
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate(theme => window.moye.updatePreferences({ theme }), theme);
    for (const scale of [1, 1.25, 1.5]) {
      await native.evaluate((window, scale) => { window.setBounds({ width: 1000, height: 800 }); window.webContents.setZoomFactor(scale); }, scale);
      await expect.poll(() => page.locator('#print-preview').evaluate(element => { const r = element.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })).toBe(true);
      await expect(page.locator('#print-save')).toBeVisible();
      await expect.poll(() => page.locator('#print-save').evaluate(button => { const r = button.getBoundingClientRect(), area = button.closest('.print-settings')!.getBoundingClientRect(); return r.top >= area.top && r.bottom <= area.bottom; })).toBe(true);
      await page.locator('#copybook-family').click();
      await expect(page.locator('#copybook-family').getByRole('option', { name: '霞鹜文楷（内置）', exact: true })).toBeVisible();
      await page.keyboard.press('Escape'); await page.locator('#print-pages').focus();
      await expect.poll(() => page.locator('#copybook-family').evaluate(element => element.matches(':open'))).toBe(false);
      await expect.poll(() => page.locator('#print-pages').evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const screenshot = await native.evaluate(async window => (await window.webContents.capturePage()).toPNG().toString('base64'));
      await fs.writeFile(info.outputPath(`${theme}-${scale}.png`), Buffer.from(screenshot, 'base64'));
    }
  }
});

test('字帖断网时精选中文字体均可预览并保存', async ({ desktop: { application, page, directory } }, info) => {
  test.setTimeout(120000);
  await application.evaluate(({ session }) => {
    (globalThis as any).__copybookNetworkRequests = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      (globalThis as any).__copybookNetworkRequests.push(details.url); callback({ cancel: true });
    });
  });
  await setContent(page, '# 离线练字\n\n进程隔离保护独立地址空间，线程共享进程资源。');
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出字帖…', exact: true }).click(); await ready(page);
  const fonts = await page.evaluate(async () => (await window.moye.listSystemFonts()).fonts);
  const families = ['华文行楷', '楷体'].filter(font => fonts.includes(font));
  for (const family of ['Moye WenKai', ...families]) {
    await page.locator('#copybook-family').selectOption(family); await ready(page);
    const result = await preview(application, page);
    expect((await pdfText(result.bytes)).join('')).toContain('进程隔离保护独立地址空间');
    const fontNames = [...Buffer.from(result.bytes).toString('latin1').matchAll(/\/BaseFont\s*\/([^\s/]+)/g)].map(match => match[1]).join(',');
    if (family === 'Moye WenKai') expect(fontNames).toContain('LXGWWenKai');
    if (family === '华文行楷') expect(fontNames).toContain('STXingkai');
    await fs.writeFile(info.outputPath(`${family}.pdf`), Buffer.from(result.bytes));
    await page.screenshot({ path: info.outputPath(`${family}.png`) });
  }
  const destination = path.join(directory, '离线字帖.pdf');
  await application.evaluate(({ dialog }, filePath) => { (dialog as any).showSaveDialog = async () => ({ canceled: false, filePath }); }, destination);
  await page.locator('#print-save').click(); await expect(page.locator('#print-preview')).toBeHidden();
  expect((await fs.readFile(destination)).subarray(0, 5).toString()).toBe('%PDF-');
  expect(await application.evaluate(() => (globalThis as any).__copybookNetworkRequests)).toEqual([]);
});

async function paperPoint(page: Page, phrase: string, end = false, occurrence = 0) {
  return page.locator('.copybook-text-layer[data-ready=true]').evaluateAll((layers, { phrase, end, occurrence }) => {
    const spans = layers.flatMap(layer => [...layer.querySelectorAll<HTMLElement>('[data-text-offset]')]);
    const text = spans.map(span => span.textContent).join('');
    let found = -1; for (let i = 0; i <= occurrence; i++) found = text.indexOf(phrase, found + 1);
    if (found < 0) throw new Error('Text not found: ' + phrase);
    let index = found + (end ? phrase.length - 1 : 0);
    const span = spans.find(span => { const length = span.textContent!.length; if (index < length) return true; index -= length; return false; })!;
    const range = document.createRange(); range.setStart(span.firstChild!, index); range.setEnd(span.firstChild!, index + 1);
    const r = range.getBoundingClientRect(); return { x: end ? r.right - 2 : r.left + 2, y: r.top + r.height / 2 };
  }, { phrase, end, occurrence });
}

test('字帖纸张上直接跨段拖选、重选并保存，原文不变', async ({ desktop: { application, page } }, info) => {
  const content = '前文不导出。甲**重复知识点**乙\n\n第二段需要保留。尾部不选。\n\n重复知识点丙';
  await setContent(page, content); await execute(page, 'export-copybook'); await ready(page);
  await page.locator('#copybook-size').fill('22');
  await page.locator('#copybook-scope').selectOption('selection');
  await expect(page.locator('#copybook-selection-needed')).toBeVisible();
  await expect(page.locator('.copybook-text-layer[data-ready=true]').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('#print-save')).toBeDisabled();
  const start = await paperPoint(page, '重复知识点'), end = await paperPoint(page, '第二段需要保留。', true);
  await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(end.x, end.y, { steps: 15 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: '使用选区', exact: true })).toBeEnabled();
  await page.screenshot({ path: info.outputPath('drag-selection.png') });
  await page.getByRole('button', { name: '使用选区', exact: true }).click(); await ready(page);
  await expect(page.locator('#copybook-size')).toHaveValue('22');
  const text = (await pdfText((await preview(application, page)).bytes)).join('');
  expect(text).toBe('重复知识点乙第二段需要保留。');
  await page.screenshot({ path: info.outputPath('selected-preview.png') });
  await page.locator('#copybook-scope').selectOption('document'); await ready(page);
  const repeatedStart = await paperPoint(page, '重复知识点丙'), repeatedEnd = await paperPoint(page, '重复知识点丙', true);
  await page.mouse.move(repeatedEnd.x, repeatedEnd.y); await page.mouse.down(); await page.mouse.move(repeatedStart.x, repeatedStart.y, { steps: 12 }); await page.mouse.up();
  await expect(page.locator('#copybook-use-selection')).toBeEnabled();
  // Keyboard activation preserves the pending native selection.
  await page.locator('#copybook-use-selection').focus(); await page.keyboard.press('Enter'); await ready(page);
  expect((await pdfText((await preview(application, page)).bytes)).join('')).toBe('重复知识点丙');
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (window as any).__editor.content())).toBe(content);
});

test('跨页拖选保留中间内容，缩放后仍能选择，选区快照不受原文更新影响', async ({ desktop: { application, page } }, info) => {
  test.setTimeout(120000);
  const paragraphs = Array.from({ length: 28 }, (_, i) => `第${String(i + 1).padStart(2, '0')}段：虚拟内存保护进程。`);
  await setContent(page, paragraphs.join('\n\n')); await execute(page, 'export-copybook'); await ready(page);
  await page.locator('#copybook-latin-family').selectOption(''); await ready(page);
  await page.locator('#print-zoom').selectOption('0.75');
  await expect(page.locator('.print-page[data-page="2"] .copybook-text-layer[data-ready=true]')).toBeVisible({ timeout: 30000 });
  const first = page.locator('.print-page[data-page="1"] [data-text-offset]').filter({ hasText: '第16段' });
  await first.scrollIntoViewIfNeeded();
  const start = await paperPoint(page, '第16段');
  await page.mouse.move(start.x, start.y); await page.mouse.down();
  await page.mouse.move(start.x + 20, start.y, { steps: 3 });
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.locator('#print-pages').evaluate(element => element.scrollTop)).toBeGreaterThan(350);
  const endSpan = page.locator('.print-page[data-page="2"] [data-text-offset]').filter({ hasText: '第20段' });
  await endSpan.scrollIntoViewIfNeeded();
  const end = await paperPoint(page, paragraphs[19], true);
  await page.mouse.move(end.x, end.y, { steps: 20 }); await page.mouse.up();
  await expect(page.locator('#copybook-use-selection')).toBeEnabled();
  await page.screenshot({ path: info.outputPath('cross-page.png') });
  await page.locator('#copybook-use-selection').click(); await ready(page);
  expect((await pdfText((await preview(application, page)).bytes)).join('')).toBe(paragraphs.slice(15, 20).join(''));
  await setContent(page, '原文已经改变');
  await expect(page.locator('#print-stale')).toContainText('选区快照');
  await page.locator('#copybook-ink').selectOption('dark'); await ready(page);
  expect((await pdfText((await preview(application, page)).bytes)).join('')).toBe(paragraphs.slice(15, 20).join(''));
  await page.locator('#copybook-scope').selectOption('document'); await page.locator('#print-refresh').click(); await ready(page);
  expect((await pdfText((await preview(application, page)).bytes)).join('')).toBe('原文已经改变');
});

test('中英文分别使用练字字体且离线可用，普通下拉框支持鼠标与上下键', async ({ desktop: { application, page, directory } }, info) => {
  await application.evaluate(({ session }) => {
    (globalThis as any).__copybookNetworkRequests = [];
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      (globalThis as any).__copybookNetworkRequests.push(details.url); callback({ cancel: true });
    });
  });
  const phrase = '中文知识要点：Process 123 C++ café. 中文继续。';
  await setContent(page, '# 中文与 English\n\n' + phrase.repeat(20) + '\n\n```cpp\nint value = 42;\n```');
  await execute(page, 'export-copybook'); await ready(page);
  const chinese = page.getByLabel('中文字体', { exact: true }), latin = page.getByLabel('英文字体', { exact: true });
  await expect(chinese).toHaveCSS('cursor', 'pointer'); await expect(latin).toHaveCSS('cursor', 'pointer');
  await expect.poll(() => chinese.locator('option:not([disabled])').count()).toBeGreaterThan(1);
  expect(await chinese.locator('option').allTextContents()).not.toContain('Arial');
  expect(await chinese.locator('option').count()).toBeLessThanOrEqual(5);
  expect(await latin.locator('option').count()).toBeLessThanOrEqual(6);
  await chinese.click(); await expect(chinese).toHaveJSProperty('tagName', 'SELECT');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await ready(page);
  await expect(chinese).not.toHaveValue('Moye WenKai');
  await chinese.selectOption('Moye WenKai');
  const family = 'Moye Handwriting';
  await expect(latin.locator('option')).toHaveText(['工整手写', '花体书信', '跟随中文']);
  await latin.selectOption(family); await ready(page);
  const result = await preview(application, page); expect(result.options.copybook.latinFont).toBe(family);
  const text = (await pdfText(result.bytes)).join(''); expect(text.match(/中文知识要点/g)?.length).toBe(20); expect(text).toContain('Process 123 C++ café.'); expect(text).toContain('int value = 42;');
  const names = [...Buffer.from(result.bytes).toString('latin1').matchAll(/\/BaseFont\s*\/([^\s/]+)/g)].map(match => match[1]).join(',');
  await fs.writeFile(info.outputPath('bilingual.pdf'), Buffer.from(result.bytes));
  expect(names).toContain('LXGWWenKai');
  // Chromium embeds this variable handwriting font as vector Type 3 glyphs.
  expect(Buffer.from(result.bytes).toString('latin1')).toMatch(/\/Subtype\s*\/Type3/);
  await latin.selectOption('Moye Letter Script'); await ready(page);
  const script = await preview(application, page);
  expect(Buffer.from(script.bytes).toString('latin1')).toContain('GreatVibes');
  expect((await pdfText(script.bytes)).join('')).toContain('Process 123 C++ café.');
  await fs.writeFile(info.outputPath('script.pdf'), Buffer.from(script.bytes));
  await page.screenshot({ path: info.outputPath('script.png') });
  const englishStart = await paperPoint(page, 'Process'), englishEnd = await paperPoint(page, 'Process 123', true);
  await page.mouse.move(englishStart.x, englishStart.y); await page.mouse.down(); await page.mouse.move(englishEnd.x, englishEnd.y, { steps: 12 }); await page.mouse.up();
  await page.locator('#copybook-use-selection').click(); await ready(page);
  expect((await pdfText((await preview(application, page)).bytes)).join('')).toBe('Process 123');
  await page.locator('#copybook-scope').selectOption('document'); await ready(page);
  await latin.selectOption(family); await ready(page);
  await page.screenshot({ path: info.outputPath('bilingual.png') });
  await page.evaluate(() => window.moye.updatePreferences({ theme: 'dark' }));
  await latin.click(); await page.screenshot({ path: info.outputPath('dropdown-dark.png') }); await page.keyboard.press('Escape');
  await expect(page.locator('#print-preview')).toBeVisible();
  const destination = path.join(directory, '中英文字帖.pdf');
  await application.evaluate(({ dialog }, filePath) => { (dialog as any).showSaveDialog = async () => ({ canceled: false, filePath }); }, destination);
  await page.locator('#print-save').click(); await expect(page.locator('#print-preview')).toBeHidden();
  await execute(page, 'export-copybook'); await ready(page); await expect(latin).toHaveValue(family);
  await latin.selectOption(''); await ready(page); expect((await preview(application, page)).options.copybook.latinFont).toBeUndefined();
  expect(await application.evaluate(() => (globalThis as any).__copybookNetworkRequests)).toEqual([]);
});
