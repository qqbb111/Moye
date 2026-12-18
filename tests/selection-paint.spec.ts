import { test as base, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import electronPath from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const test = base.extend<{ desktop: { application: ElectronApplication; page: Page } }>({
  desktop: async ({}, use) => {
    const root = await fs.realpath('.'), staging = path.join(root, '.test-data');
    await fs.mkdir(staging, { recursive: true });
    if (await fs.realpath(staging) !== staging) throw new Error('Unexpected selection-test staging path');
    const directory = await fs.mkdtemp(path.join(staging, 'desktop-selection-'));
    const env: NodeJS.ProcessEnv = { ...process.env, MOYE_USER_DATA: path.join(directory, 'profile'), MOYE_TEST: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    let application: ElectronApplication | undefined;
    try {
      application = await electron.launch({
        executablePath: process.env.MOYE_TEST_EXE ?? electronPath as unknown as string,
        args: process.env.MOYE_TEST_EXE ? [] : ['.'], cwd: root,
        env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
      });
      const page = await application.firstWindow();
      await page.locator('.editor-slot:not([hidden]) .markdown-editor, #empty:not([hidden])').first().waitFor();
      if (!await page.locator('.editor-slot:not([hidden]) .markdown-editor').count()) await page.evaluate(() => window.moye.newDocument());
      await page.locator('.editor-slot:not([hidden]) .markdown-editor').waitFor();
      const native = await application.browserWindow(page);
      await native.evaluate(window => { window.setBounds({ width: 1180, height: 850 }); window.show(); window.focus(); });
      await use({ application, page });
    } finally {
      try { await application?.close(); } finally {
        if (await fs.realpath(directory) !== directory || path.dirname(directory) !== staging) throw new Error('Selection-test staging path changed');
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  },
});

type Target = 'inline' | 'block';
type Rect = { left: number; top: number; right: number; bottom: number };
const words = { inline: 'SELECTABLE_CODE_12345', block: 'NESTED_CODE_12345' } as const;
const source = `前文。\n\n行内 \`${words.inline}\` 末尾。\n\n\`\`\`text\n${words.block}\n第二行不在选区\n\`\`\`\n\n后文。`;

async function select(page: Page, target: Target, range: boolean) {
  return page.evaluate(({ target, word, range }) => {
    const outer = (window as any).__editor.active().view;
    const field = outer.dom.querySelector('.code-content .cm-editor');
    const view = target === 'inline' ? outer : outer.constructor.findFromDOM(field);
    const from = view.state.doc.toString().indexOf(word) + 1, to = from + word.length - 2;
    if (from < 1) throw new Error('Selection fixture text is missing');
    // A caret inside the same element keeps Markdown delimiters and geometry
    // identical before and after selecting; only the selection should change.
    view.dispatch({ selection: { anchor: from, head: range ? to : from }, scrollIntoView: true });
    view.focus();
    return { from, to, expected: view.state.sliceDoc(from, to) };
  }, { target, word: words[target], range });
}

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function selectedRect(page: Page, target: Target, from: number, to: number): Promise<Rect> {
  return page.evaluate(({ target, from, to }) => {
    const outer = (window as any).__editor.active().view;
    const view = target === 'inline' ? outer : outer.constructor.findFromDOM(outer.dom.querySelector('.code-content .cm-editor'));
    const start = view.coordsAtPos(from), end = view.coordsAtPos(to);
    if (!start || !end) throw new Error('Selection is outside the viewport');
    return { left: start.left, right: end.left, top: start.top, bottom: start.bottom };
  }, { target, from, to });
}

async function backgroundChange(page: Page, before: string, after: string, rect: Rect) {
  return page.evaluate(async ({ before, after, rect }) => {
    const pixels = async (url: string) => {
      const image = new Image(); image.src = url; await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
      return { data: context.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height };
    };
    const [a, b] = await Promise.all([pixels(before), pixels(after)]);
    if (a.width !== b.width || a.height !== b.height) throw new Error('Window size changed during selection capture');
    const scale = a.width / innerWidth;
    // Exclude the caret's former position and select only one visual line.
    const left = Math.ceil(rect.left * scale) + 3, right = Math.floor(rect.right * scale) - 3;
    const top = Math.ceil(rect.top * scale) + 1, bottom = Math.floor(rect.bottom * scale) - 1;
    const colors = new Map<number, number>();
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = (y * a.width + x) * 4, rgb = (a.data[i] << 16) | (a.data[i + 1] << 8) | a.data[i + 2];
      colors.set(rgb, (colors.get(rgb) ?? 0) + 1);
    }
    const [mode] = [...colors].sort((a, b) => b[1] - a[1])[0] ?? [0];
    const background = [(mode >> 16) & 255, (mode >> 8) & 255, mode & 255];
    let sampled = 0, changed = 0, totalDelta = 0;
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = (y * a.width + x) * 4;
      // Restrict the assertion to the existing background. Merely recoloring
      // selected glyphs must not pass when an opaque code surface hides it.
      if (background.some((value, offset) => Math.abs(a.data[i + offset] - value) > 2)) continue;
      const delta = Math.max(...background.map((_, offset) => Math.abs(a.data[i + offset] - b.data[i + offset])));
      sampled++; totalDelta += delta; if (delta > 6) changed++;
    }
    return { background, sampled, changedFraction: changed / Math.max(1, sampled), averageDelta: totalDelta / Math.max(1, sampled) };
  }, { before, after, rect });
}

test('六种主题行内代码和嵌入代码块的选区底色可见且可复制', async ({ desktop: { application, page } }, info) => {
  test.setTimeout(90000);
  const native = await application.browserWindow(page);
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  const report: unknown[] = [];
  await page.evaluate(source => (window as any).__editor.setContent(source), source);
  for (const theme of ['light', 'dark', 'copilot', 'workbuddy', 'terracotta', 'transparent']) {
    await page.evaluate(theme => (window as any).__editor.execute(theme), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.evaluate(() => document.fonts.ready);
    for (const target of ['inline', 'block'] as const) {
      const { from, to, expected } = await select(page, target, false); await settle(page);
      const initial = await selectedRect(page, target, from, to);
      const before = await native.evaluate(async window => (await window.capturePage()).toDataURL());
      await select(page, target, true); await settle(page);
      const rect = await selectedRect(page, target, from, to);
      for (const edge of ['left', 'top', 'right', 'bottom'] as const) expect(Math.abs(rect[edge] - initial[edge]), `${theme}/${target}: ${edge} moved`).toBeLessThan(.5);
      const after = await native.evaluate(async window => (await window.capturePage()).toDataURL());
      if (target === 'inline' && ['light', 'dark', 'terracotta'].includes(theme)) {
        await fs.writeFile(info.outputPath(`${theme}-inline-selected.png`), Buffer.from(after.split(',')[1], 'base64'));
      }
      const paint = await backgroundChange(page, before, after, rect);
      report.push({ theme, target, ...paint });
      if (paint.sampled < 30 || paint.changedFraction < .75) {
        await info.attach(`${theme}-${target}-before`, { body: Buffer.from(before.split(',')[1], 'base64'), contentType: 'image/png' });
        await info.attach(`${theme}-${target}-selected`, { body: Buffer.from(after.split(',')[1], 'base64'), contentType: 'image/png' });
      }
      expect(paint.sampled, `${theme}/${target}: background sample`).toBeGreaterThan(30);
      expect(paint.changedFraction, `${theme}/${target}: ${JSON.stringify(paint)}`).toBeGreaterThan(.75);
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(expected);
      await page.keyboard.press('Control+c');
      await expect.poll(() => application.evaluate(({ clipboard }) => clipboard.readText())).toBe(expected);
      // Painted selection must remain transparent to pointer hit testing.
      expect(await page.evaluate(rect => !!document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)?.closest('.cm-selectionLayer'), rect)).toBe(false);
    }
    expect(await page.evaluate(() => (window as any).__editor.content())).toBe(source);
  }
  await fs.writeFile(info.outputPath('selection-backgrounds.json'), JSON.stringify(report, null, 2));
  expect(errors).toEqual([]);
});
