import { BrowserWindow, net, type PrintToPDFOptions } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { printGeometry, type PrintOptions, type PdfPreviewResult } from '../shared/print';
import { bundledCopybookFont, requirePrintFont } from './fonts';
import { COPYBOOK_FONT } from '../shared/print';
import { BUNDLED_COPYBOOK_FONTS } from '../shared/copybook-fonts';
import { layoutCopybook } from './copybook-layout';
import { promises as fs } from 'node:fs';
import path from 'node:path';

interface PrintedPdf { bytes: Buffer; missingImages: number }
interface CachedPdf extends PrintedPdf { id: string; documentId: string; title: string; path: string | null; options: PrintOptions }
interface PrintJob { abort: AbortController; window?: BrowserWindow }
interface Slot { epoch: number; tail: Promise<void>; value?: CachedPdf; job?: PrintJob }
const cssString = (text: string) => '"' + text.replace(/["\\<\u0000-\u001f\u007f]/g, c => '\\' + (c.charCodeAt(0) || 0xfffd).toString(16) + ' ') + '"';
const paperFonts = [
  { family: 'Moye Noto Sans SC', basename: 'NotoSansSC-Variable', weight: '100 900', style: 'normal' },
  { family: 'Moye Noto Serif SC', basename: 'NotoSerifSC-Variable', weight: '200 900', style: 'normal' },
  { family: 'Moye Cascadia Mono', basename: 'CascadiaMono', weight: '200 700', style: 'normal' },
  { family: 'Moye Cascadia Mono', basename: 'CascadiaMonoItalic', weight: '200 700', style: 'italic' },
] as const;
const paperFontData = new Map<string, Promise<string>>();
function paperFontURL(basename: typeof paperFonts[number]['basename']) {
  let pending = paperFontData.get(basename);
  if (!pending) {
    pending = (async () => {
      const directory = path.resolve(__dirname, '../dist/assets');
      const files = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error; });
      const filename = files.find(file => file.startsWith(basename + '-') && file.endsWith('.woff2'));
      const file = filename ? path.join(directory, filename) : path.resolve(__dirname, '../assets/fonts', basename + '.woff2');
      return `data:font/woff2;base64,${(await fs.readFile(file)).toString('base64')}`;
    })().catch(error => { paperFontData.delete(basename); throw error; });
    paperFontData.set(basename, pending);
  }
  return pending;
}

function stop(job?: PrintJob) {
  job?.abort.abort();
  if (job?.window && !job.window.isDestroyed()) job.window.destroy();
}

async function resolveImages(html: string, signal: AbortSignal) {
  if (!/<head>/i.test(html)) throw new Error('打印文档格式不正确');
  html = html.replace(/<head>/i, '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; font-src data:; style-src \'unsafe-inline\'; script-src \'none\'; base-uri \'none\'; form-action \'none\'">');
  const imageTag = /<img\b(?:[^"'>]|"[^"]*"|'[^']*')*>/gi;
  const attributes = /\s+([^\s=/>]+)(?:="([^"]*)"|='([^']*)')?/g;
  const urls = new Set<string>();
  for (const [tag] of html.matchAll(imageTag)) for (const [, name, double, single] of tag.matchAll(attributes)) {
    const url = double ?? single;
    if (name.toLowerCase() === 'src' && url && /^moye-media:/i.test(url)) urls.add(url);
  }
  const sources = [...urls];
  const embedded = new Map<string, string>();
  for (let index = 0; index < sources.length; index += 4) {
    await Promise.all(sources.slice(index, index + 4).map(async url => {
      try {
        const response = await net.fetch(url.replaceAll('&amp;', '&'), { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
        const mime = response.headers.get('content-type');
        if (!response.ok || !mime?.startsWith('image/')) return;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length <= 20 * 1024 * 1024) embedded.set(url, `data:${mime};base64,${bytes.toString('base64')}`);
      } catch { signal.throwIfAborted(); }
    }));
    signal.throwIfAborted();
  }
  return html.replace(imageTag, tag => tag.replace(attributes, (attribute, name: string, double?: string, single?: string) => {
    if (name.toLowerCase() !== 'src') return attribute;
    const url = double ?? single ?? '';
    const data = embedded.get(url);
    if (data) return ` src="${data}"`;
    return /^data:image\//i.test(url) ? attribute : '';
  }));
}

async function print(html: string, title: string, options: PrintOptions, job: PrintJob, firstPage = false) {
  const signal = job.abort.signal;
  signal.throwIfAborted();
  const terracotta = !options.copybook && /<body class="terracotta-document terracotta-print(?: |")/.test(html);
  const copybookFonts: Array<{ family: string; url: string }> = [];
  if (options.copybook) {
    requirePrintFont(options.copybook.font);
    if (options.copybook.latinFont) requirePrintFont(options.copybook.latinFont);
    for (const family of new Set([COPYBOOK_FONT, options.copybook.font, options.copybook.latinFont])) {
      if (family && Object.hasOwn(BUNDLED_COPYBOOK_FONTS, family)) copybookFonts.push({ family, url: await bundledCopybookFont(family) });
    }
    signal.throwIfAborted();
    // Windows 枚举的是字体家族名；local() 查找完整字面名/PostScript 名，
    // 两者不一定相同（如系统安装的“霞鹜文楷”）。直接按家族名选择字体。
    const family = (font: string) => `${cssString(font)},'Moye WenKai','Microsoft YaHei',sans-serif`;
    const local = `.copybook-text{font-family:${family(options.copybook.font)}}` + (options.copybook.latinFont ? `.copybook-latin{font-family:${family(options.copybook.latinFont)}}` : '');
    html = html.replace(/<\/head>/i, `<style>${local}body{width:186mm}</style></head>`);
  }
  // Margin boxes avoid Electron's separate header/footer renderer on each page.
  const number = firstPage ? 'counter(page)' : "counter(page) ' / ' counter(pages)";
  const footerFont = terracotta ? '8pt "Moye Cascadia Mono","Moye Noto Sans SC",sans-serif' : '8pt "Microsoft YaHei","Segoe UI",sans-serif';
  const footerStyle = '<style id="moye-print-footer">@page{@bottom-left{content:' + cssString(title) + ';font:' + footerFont + ';color:#555;width:70%;white-space:nowrap}@bottom-right{content:' + number + ';font:' + footerFont + ';color:#555;text-align:right}}</style>';
  html = html.replace(/<\/head>/i, footerStyle + '</head>');
  const geometry = printGeometry(options.layout), width = Math.round((geometry.widthMm - 2 * geometry.sideMm) * 96 / 25.4);
  const window = new BrowserWindow({ show: false, width, height: 1000, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, backgroundThrottling: false } });
  job.window = window;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  await window.loadURL('data:text/html;charset=utf-8;base64,' + Buffer.from(html).toString('base64'));
  signal.throwIfAborted();
  // A full CJK face exceeds Chromium's navigation URL limit. Load it after the
  // small HTML document; it never traverses the renderer's export IPC payload.
  if (copybookFonts.length) {
    try {
      await window.webContents.executeJavaScript(`(async () => { for (const item of ${JSON.stringify(copybookFonts)}) { const font = new FontFace(item.family, 'url(' + item.url + ')'); document.fonts.add(await font.load()); } })()`);
    } catch (error) { signal.throwIfAborted(); throw new Error('内置字体加载失败，无法生成字帖', { cause: error }); }
    signal.throwIfAborted();
  }
  if (terracotta) {
    try {
      // Load complete CJK faces after navigation. Neither the HTML data URL nor
      // the renderer IPC contains these large fonts, including first-page jobs.
      for (const face of paperFonts) {
        const url = await paperFontURL(face.basename);
        signal.throwIfAborted();
        await window.webContents.executeJavaScript(`(async () => { const face = ${JSON.stringify(face)}; const font = new FontFace(face.family, 'url(' + ${JSON.stringify(url)} + ')', { weight: face.weight, style: face.style }); document.fonts.add(await font.load()); })()`);
      }
    } catch (error) { signal.throwIfAborted(); throw new Error('纸页主题字体加载失败，请重试导出', { cause: error }); }
    signal.throwIfAborted();
  }
  const maxHeight = (geometry.heightMm - geometry.topMm - geometry.bottomMm) * 96 / 25.4;
  const columnWidth = options.layout === 'portrait' ? width : (width - geometry.columnGapMm * 96 / 25.4) / 2;
  const missingImages = await window.webContents.executeJavaScript(`(async () => {
    try {
      await document.fonts.ready;
      if (${!!options.copybook}) {
        try {
          for (const font of ${JSON.stringify([...new Set([options.copybook?.font, options.copybook?.latinFont].filter((font): font is string => !!font))].map(font => ({ rule: `${options.copybook?.fontPt ?? 18}pt ${cssString(font)}`, bundled: Object.hasOwn(BUNDLED_COPYBOOK_FONTS, font) })))}) {
            const faces = await document.fonts.load(font.rule);
            // 系统字体不注册为 FontFace，正常加载时也可能返回空列表。
            if ((font.bundled && !faces.length) || faces.some(face => face.status !== 'loaded')) throw new Error('Font unavailable');
          }
        } catch { throw new Error('所选本机字体加载失败，请重新选择字体或使用内置霞鹜文楷'); }
      }
      const images = Array.from(document.images);
      await Promise.all(images.map(image => image.decode().catch(() => {})));
      let missingImages = 0;
      for (const image of images) {
        if (image.naturalWidth) continue;
        const placeholder = document.createElement('span');
        placeholder.className = 'print-missing-image';
        const alt = image.alt.trim();
        placeholder.textContent = alt ? '图片不可用 · ' + alt : '图片不可用';
        (image.closest('picture') ?? image).replaceWith(placeholder);
        missingImages++;
      }
      const context = document.createElement('canvas').getContext('2d');
      context.font = ${JSON.stringify(footerFont)};
      const title = ${JSON.stringify(title)};
      const parts = Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(title), part => part.segment);
      let label = title;
      while (parts.length && context.measureText(label).width > ${width * .65}) {
        parts.pop();
        label = parts.join('') + '…';
      }
      document.getElementById('moye-print-footer').sheet.cssRules[0].cssRules[0].style.content = '"' + CSS.escape(label) + '"';
      const columnWidth = ${columnWidth}, maxHeight = ${maxHeight};
      for (const math of document.querySelectorAll('math')) {
        const block = math.closest('p,li,td,th,blockquote');
        const style = block ? getComputedStyle(block) : null;
        const available = Math.max(1, Math.min(columnWidth, block ? block.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) : columnWidth));
        math.style.maxWidth = 'none';
        const natural = math.getBoundingClientRect().width;
        if (natural > available) math.style.fontSize = (parseFloat(getComputedStyle(math).fontSize) * available / natural) + 'px';
        math.style.maxWidth = '100%';
      }
      for (const code of document.querySelectorAll('.print-code')) {
        const lineHeight = parseFloat(getComputedStyle(code).lineHeight);
        let count = 0;
        for (const row of code.querySelectorAll('.print-code-line')) {
          const height = row.getBoundingClientRect().height;
          count += Math.max(1, Math.round(height / lineHeight));
          if (height > maxHeight) row.classList.add('tall-line');
        }
        if (count <= 12) code.classList.add('short');
        for (const lead of code.querySelectorAll('.print-code-lead')) {
          if (lead.getBoundingClientRect().height > maxHeight) lead.classList.add('tall-line');
        }
      }
      return missingImages;
    } catch (error) { return error.message; }
  })()`);
  if (typeof missingImages !== 'number') throw new Error(String(missingImages));
  signal.throwIfAborted();
  if (options.copybook) { await window.webContents.executeJavaScript(`(${layoutCopybook.toString()})()`); signal.throwIfAborted(); }
  const printOptions: PrintToPDFOptions = {
    pageSize: 'A4', landscape: options.layout !== 'portrait', printBackground: true, scale: 1, displayHeaderFooter: false, generateTaggedPDF: false,
    margins: { top: geometry.topMm / 25.4, bottom: geometry.bottomMm / 25.4, left: geometry.sideMm / 25.4, right: geometry.sideMm / 25.4 },
    ...(firstPage ? { pageRanges: '1' } : {}),
  };
  const bytes = await window.webContents.printToPDF(printOptions);
  return { bytes, missingImages };
}

export class PdfPreviews {
  private slots = new Map<string, Slot>();
  private firstPages = new Map<string, { requestId: string; job: PrintJob }>();
  private recent = new Map<string, Map<string, PrintedPdf>>();

  private releaseFirstPage(owner: string, requestId?: string) {
    const first = this.firstPages.get(owner);
    if (!first || (requestId && first.requestId !== requestId)) return;
    this.firstPages.delete(owner);
    stop(first.job);
  }
  release(owner: string) {
    this.releaseFirstPage(owner);
    const slot = this.slots.get(owner);
    this.slots.delete(owner);
    stop(slot?.job);
  }
  dispose(owner: string) { this.release(owner); this.recent.delete(owner); }
  get(owner: string, id: string): CachedPdf {
    const pdf = this.slots.get(owner)?.value;
    if (!pdf || pdf.id !== id) throw new Error('预览已失效，请重新生成');
    return pdf;
  }
  async previewFirstPage(owner: string, title: string, html: string, options: PrintOptions, requestId: string, deliver: (bytes: Uint8Array) => void) {
    this.releaseFirstPage(owner);
    const job = { abort: new AbortController() }, first = { requestId, job };
    this.firstPages.set(owner, first);
    try {
      html = await resolveImages(html, job.abort.signal);
      const { bytes } = await print(html, title, options, job, true);
      if (this.firstPages.get(owner) === first) deliver(new Uint8Array(bytes));
    } catch {
      // The optional first page may be canceled or omit a definition used by
      // the prefix. Full-document generation reports authoritative errors.
    } finally {
      if (this.firstPages.get(owner) === first) this.firstPages.delete(owner);
      stop(job);
    }
  }
  async preview(owner: string, document: { id: string; title: string; path: string | null }, html: string, options: PrintOptions, requestId?: string): Promise<PdfPreviewResult> {
    let slot = this.slots.get(owner);
    if (!slot) { slot = { epoch: 0, tail: Promise.resolve() }; this.slots.set(owner, slot); }
    const epoch = ++slot.epoch, previous = slot.tail;
    slot.value = undefined;
    stop(slot.job);
    const job = { abort: new AbortController() };
    slot.job = job;
    let done!: () => void;
    slot.tail = new Promise<void>(resolve => { done = resolve; });
    const current = () => this.slots.get(owner) === slot && slot.epoch === epoch;
    await previous;
    try {
      if (!current()) return { ok: false, canceled: true };
      html = await resolveImages(html, job.abort.signal);
      if (!current()) return { ok: false, canceled: true };
      const key = createHash('sha256').update(JSON.stringify([document.id, document.title, document.path, options])).update(html).digest('hex');
      let recent = this.recent.get(owner);
      const printed = recent?.get(key) ?? await print(html, document.title, options, job);
      if (!current()) return { ok: false, canceled: true };
      const id = randomUUID();
      const { bytes, missingImages } = printed;
      slot.value = { id, documentId: document.id, title: document.title, path: document.path, ...printed, options };
      if (bytes.length <= 16 * 1024 * 1024) {
        if (!recent) this.recent.set(owner, recent = new Map());
        recent.delete(key);
        recent.set(key, printed);
        while (recent.size > 4 || [...recent.values()].reduce((sum, pdf) => sum + pdf.bytes.length, 0) > 32 * 1024 * 1024) recent.delete(recent.keys().next().value!);
      }
      return { ok: true, previewId: id, bytes: new Uint8Array(bytes), missingImages };
    } catch (error) { return current() ? { ok: false, message: (error as Error).message } : { ok: false, canceled: true }; }
    finally {
      if (requestId) this.releaseFirstPage(owner, requestId);
      stop(job);
      if (slot.job === job) slot.job = undefined;
      done();
    }
  }
}
