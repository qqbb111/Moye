import * as pdfjs from 'pdfjs-dist';
import workerURL from 'pdfjs-dist/build/pdf.worker.mjs?url';
import './themes/print-preview.css';
import { printHTML } from './print-export';
import { mapCopybookSelection, selectedPdfText } from './copybook-selection';
import { COPYBOOK_PRINT_FONT } from '../shared/copybook-fonts';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { FontPicker } from './font-picker';
import { icon } from './icons';
import { printPrefix, printPreferences, optionsFromPreferences, copybookPreferences, type PrintSelection, type PrintOptions, type PrintPreferences, type PrintLayout } from '../shared/print';
import type { DocumentView } from '../shared/types';
import type { Theme } from '../shared/branding';

pdfjs.GlobalWorkerOptions.workerSrc = workerURL;
export class PrintPreview {
  readonly dialog = document.createElement('dialog');
  private snapshot!: DocumentView;
  private theme: Theme = 'light';
  private preferences!: PrintPreferences;
  private generation = 0;
  private paintGeneration = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private pdf?: pdfjs.PDFDocumentProxy;
  private loading?: pdfjs.PDFDocumentLoadingTask;
  private worker?: pdfjs.PDFWorker;
  private prepared = new Map<string, string>();
  private preparedSource = '';
  private observer?: IntersectionObserver;
  private renders = new Map<number, pdfjs.RenderTask>();
  private id = '';
  private request?: { id: string; generation: number; documentId: string; abort: AbortController; final: boolean };
  private lastLayout: PrintLayout = 'portrait';
  private returnFocus?: () => void;
  private copybook = false;
  private selection?: PrintSelection;
  private selectionSnapshot!: DocumentView;
  private fontPicker: FontPicker;
  private latinFontPicker: FontPicker;
  private pendingSelection?: PrintSelection;
  private selectionMap?: ReturnType<typeof mapCopybookSelection>;
  private textPages = new Map<number, { content: TextContent; offsets: number[] }>();
  private textRenders = new Set<pdfjs.TextLayer>();
  private printedSnapshot?: DocumentView;
  constructor(private read: (id: string) => DocumentView | undefined, private media: (id: string, url: string) => string, private readTheme: () => Theme = () => 'light') {
    this.dialog.id = 'print-preview'; this.dialog.setAttribute('aria-label', '打印预览'); this.dialog.tabIndex = -1;
    this.dialog.innerHTML = `<header class="print-header"><div><strong>打印预览</strong><span id="print-document"></span></div><button id="print-close" aria-label="关闭打印预览">${icon('close')}</button></header>
      <div class="print-body"><aside class="print-settings"><div id="print-standard-settings"><label>纸张与版式<select id="print-layout"><option value="portrait">A4 纵向 · 单栏</option><option value="landscape-two-column">A4 横向 · 双栏</option></select></label><label>代码配色<select id="print-color"><option value="mono">黑白省墨</option><option value="light">浅色语法高亮</option></select></label><label>代码字号 <span class="print-unit">pt</span><input id="print-font" type="number" min="8" max="12" step="0.5"></label><label class="print-checkbox"><input id="print-lines" type="checkbox">显示代码行号</label></div><div id="copybook-settings" hidden><label>内容范围<select id="copybook-scope"><option value="document">整篇文档</option><option value="selection">选中内容</option></select></label><div id="copybook-selection-needed" hidden><p>在右侧拖选文字，再点“使用选区”。</p></div><div id="copybook-font-picker"></div><div id="copybook-latin-font-picker"></div><div id="copybook-font-sample" aria-label="英文字体示例">Aa Bb Cc · Hello!</div><label>字号 <span class="print-unit">pt</span><input id="copybook-size" type="number" min="14" max="28" step="1" value="18"></label><label>字色深浅<select id="copybook-ink"><option value="light">浅</option><option value="medium">中</option><option value="dark">深</option></select></label></div><div id="print-stale" hidden><span id="print-stale-text">原文已更新</span><button id="print-refresh">刷新预览</button></div><button id="print-save" disabled>保存 PDF…</button><p id="print-status" role="alert" hidden></p></aside>
      <section class="print-preview-area"><div class="print-toolbar"><div class="print-page-info"><span id="print-page-count"></span><span id="print-busy" aria-label="正在排版" role="status" hidden></span><button id="copybook-use-selection" type="button" title="在纸张上拖选文字，可跨段、跨页选择" disabled hidden>使用选区</button></div><label>缩放<select id="print-zoom" aria-label="预览缩放"><option value="fit">适合宽度</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option></select></label></div><div id="print-pages" tabindex="0" aria-label="PDF 页面预览"></div></section></div>`;
    document.body.append(this.dialog);
    const fontChanged = () => { this.updateFontSample(); if (this.dialog.open && this.copybook) this.schedule(); };
    this.fontPicker = new FontPicker(this.get('#copybook-font-picker'), 'copybook-family', '中文字体', 'chinese', fontChanged);
    this.latinFontPicker = new FontPicker(this.get('#copybook-latin-font-picker'), 'copybook-latin-family', '英文字体', 'latin', fontChanged);
    this.get('#copybook-use-selection').onmousedown = event => event.preventDefault();
    this.get('#copybook-use-selection').onclick = () => {
      if (!this.pendingSelection || !this.printedSnapshot) return;
      this.selection = this.pendingSelection; this.selectionSnapshot = { ...this.printedSnapshot };
      this.get<HTMLSelectElement>('#copybook-scope').value = 'selection';
      this.get('#print-pages').scrollTop = 0;
      this.observe(this.read(this.snapshot.id)); this.schedule(0);
    };
    document.addEventListener('selectionchange', () => this.captureSelection());
    for (const id of ['#copybook-size', '#copybook-ink']) this.get(id).oninput = () => this.schedule();
    this.get('#copybook-scope').oninput = () => {
      this.observe(this.read(this.snapshot.id));
      if (!this.selection && this.id && this.pdf) {
        // Choosing a range uses the full paper already on screen.
        this.get('#copybook-selection-needed').hidden = !this.selectedScope();
        this.get<HTMLButtonElement>('#print-save').disabled = this.selectedScope();
      } else this.schedule();
    };
    window.moye.onPdfFirstPage(page => {
      const request = this.request;
      if (!request || request.final || page.requestId !== request.id || page.documentId !== request.documentId || request.generation !== this.generation || !this.dialog.open) return;
      void this.displayPdf(page.bytes, request.generation).then(visible => {
        if (visible && !request.final) this.get('#print-page-count').textContent = '首页预览';
      }).catch(() => {});
    });
    this.get<HTMLButtonElement>('#print-close').onclick = () => this.close();
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
    this.get('#print-layout').onchange = () => {
      this.rememberFont(); this.lastLayout = this.get<HTMLSelectElement>('#print-layout').value as PrintLayout;
      this.get<HTMLInputElement>('#print-font').value = String(this.preferences.fonts[this.lastLayout]); this.schedule();
    };
    for (const selector of ['#print-color', '#print-font', '#print-lines']) this.get(selector).oninput = () => this.schedule();
    this.get('#print-zoom').onchange = () => this.paintPages();
    let previousWidth = 0; let resizeTimer: ReturnType<typeof setTimeout>;
    new ResizeObserver(() => { const width = this.get('#print-pages').clientWidth; if (width === previousWidth) return; previousWidth = width; clearTimeout(resizeTimer); if (this.dialog.open && this.pdf && this.id && this.get<HTMLSelectElement>('#print-zoom').value === 'fit') resizeTimer = setTimeout(() => void this.paintPages(), 100); }).observe(this.get('#print-pages'));
    this.get('#print-refresh').onclick = () => { const next = this.read(this.snapshot.id); if (next) { this.snapshot = { ...next }; this.observe(next); this.get('#print-document').textContent = next.title; this.schedule(0); } };
    this.get('#print-save').onclick = () => void this.save();
    this.dialog.addEventListener('close', () => { if (!this.dialog.open && this.worker) this.close(); });
  }
  private get<T extends HTMLElement = HTMLElement>(selector: string) { return this.dialog.querySelector<T>(selector)!; }
  open(document: DocumentView, preferences?: PrintPreferences, returnFocus?: () => void, copybook?: { selection?: PrintSelection }) {
    if (this.worker) { this.returnFocus = undefined; this.close(); }
    this.returnFocus = returnFocus;
    this.theme = this.readTheme();
    this.copybook = !!copybook; this.get('#print-pages').classList.toggle('copybook-pages', this.copybook); this.selection = copybook?.selection; this.selectionSnapshot = { ...document };
    this.get('#print-standard-settings').hidden = this.copybook; this.get('#copybook-settings').hidden = !this.copybook;
    this.dialog.querySelector('.print-header strong')!.textContent = this.copybook ? '字帖预览' : '打印预览';
    this.dialog.setAttribute('aria-label', this.copybook ? '字帖预览' : '打印预览');
    this.get<HTMLSelectElement>('#copybook-scope').value = this.selection ? 'selection' : 'document';
    const settings = copybookPreferences(preferences?.copybook);
    this.get('#copybook-use-selection').hidden = !this.copybook;
    this.fontPicker.set(settings.font); this.latinFontPicker.set(preferences?.copybook ? settings.latinFont ?? '' : COPYBOOK_PRINT_FONT); this.get<HTMLInputElement>('#copybook-size').value = String(settings.fontPt);
    this.get<HTMLSelectElement>('#copybook-ink').value = settings.ink;
    this.updateFontSample();
    this.snapshot = { ...document }; this.preferences = printPreferences(preferences); const options = optionsFromPreferences(this.preferences); this.lastLayout = options.layout;
    this.get<HTMLSelectElement>('#print-layout').value = options.layout; this.get<HTMLSelectElement>('#print-color').value = options.color;
    this.get<HTMLInputElement>('#print-font').value = String(options.codeFontPt); this.get<HTMLInputElement>('#print-lines').checked = options.lineNumbers;
    this.worker = new pdfjs.PDFWorker(); void this.worker.promise.catch(() => {});
    this.get('#print-document').textContent = document.title; this.get('#print-stale').hidden = true; this.get('#print-page-count').textContent = ''; this.dialog.showModal(); this.dialog.focus({ preventScroll: true }); this.observe(document); this.schedule(0);
    if (this.copybook) { void this.fontPicker.load(); void this.latinFontPicker.load(); }
  }
  private selectedScope() { return this.copybook && this.get<HTMLSelectElement>('#copybook-scope').value === 'selection'; }
  private inputDocument() { return this.selectedScope() && this.selection ? this.selectionSnapshot : this.snapshot; }
  observe(document?: DocumentView) {
    if (!this.dialog.open) return;
    const snapshot = this.inputDocument();
    this.get('#print-stale').hidden = !!document && document.revision === snapshot.revision && document.title === snapshot.title;
    this.get('#print-stale-text').textContent = this.selectedScope() ? '原文已更新；当前为选区快照，可切回整篇文档刷新后重选。' : '原文已更新';
    this.get('#print-refresh').hidden = this.selectedScope(); this.get<HTMLButtonElement>('#print-refresh').disabled = !document;
  }
  documentId() { return this.snapshot?.id; }
  private rememberFont() { const input = this.get<HTMLInputElement>('#print-font'); if (input.checkValidity() && input.value !== '') this.preferences.fonts[this.lastLayout] = Number(input.value); }
  private options(): PrintOptions { if (this.copybook) return { layout: 'portrait', color: 'mono', codeFontPt: 10, lineNumbers: false, copybook: { font: this.fontPicker.value(), ...(this.latinFontPicker.value() ? { latinFont: this.latinFontPicker.value() } : {}), fontPt: Number(this.get<HTMLInputElement>('#copybook-size').value), ink: this.get<HTMLSelectElement>('#copybook-ink').value as 'light' | 'medium' | 'dark' } }; return { layout: this.get<HTMLSelectElement>('#print-layout').value as PrintLayout, color: this.get<HTMLSelectElement>('#print-color').value as PrintOptions['color'], codeFontPt: Number(this.get<HTMLInputElement>('#print-font').value), lineNumbers: this.get<HTMLInputElement>('#print-lines').checked }; }
  private schedule(delay = 400) {
    clearTimeout(this.timer); const generation = ++this.generation; this.id = ''; delete this.dialog.dataset.previewId; this.get<HTMLButtonElement>('#print-save').disabled = true; this.get<HTMLSelectElement>('#print-zoom').disabled = true;
    if (this.request) {
      this.request.abort.abort();
      this.request = undefined;
      void window.moye.releasePdf();
    }
    this.clearPdf();
    this.get('#print-page-count').textContent = '';
    this.dialog.dataset.generation = String(generation);
    this.message(''); this.get('#print-busy').hidden = false; this.get('#print-save').textContent = '正在生成…';
    this.get('#print-pages').style.setProperty('--paper-aspect', this.options().layout === 'portrait' ? '210 / 297' : '297 / 210');
    const missingSelection = this.selectedScope() && !this.selection;
    this.get('#copybook-selection-needed').hidden = !missingSelection; this.get('#print-pages').setAttribute('aria-label', this.copybook ? '字帖页面，可拖选文字' : 'PDF 页面预览');
    const input = this.get<HTMLInputElement>(this.copybook ? '#copybook-size' : '#print-font');
    if (this.copybook && (!this.fontPicker.valid() || !this.latinFontPicker.valid())) { this.message('所选字体尚不可用，请选择可用字体或重试读取。'); this.finishBusy(); return; }
    if (!input.checkValidity() || input.value === '') { this.message(this.copybook ? '字号范围为 14–28pt，步长 1pt' : '字号范围为 8–12pt，步长 0.5pt'); this.finishBusy(); return; }
    this.rememberFont();
    this.timer = setTimeout(() => void this.generate(generation), delay);
  }
  private async generate(generation: number) {
    const options = this.options(), snapshot = this.inputDocument(), selection = this.selectedScope() ? this.selection : undefined;
    const request = { id: crypto.randomUUID(), generation, documentId: snapshot.id, abort: new AbortController(), final: false };
    const signal = request.abort.signal;
    this.request = request;
    try {
      const source = JSON.stringify([snapshot.id, snapshot.title, snapshot.path, snapshot.content, selection, this.theme]);
      if (source !== this.preparedSource) { this.prepared.clear(); this.preparedSource = source; }
      const key = JSON.stringify(options);
      let html = this.prepared.get(key);
      if (!html) {
        const theme = this.theme;
        const host = { id: snapshot.id, media: (url: string) => this.media(snapshot.id, url), link: () => {}, changed: () => {}, theme: () => theme };
        const prefix = options.copybook ? undefined : printPrefix(snapshot.content);
        if (prefix?.trim()) {
          void printHTML(prefix, snapshot.title, host, options, signal, true).then(first => {
            if (!signal.aborted && !request.final) void window.moye.previewPdfFirstPage(snapshot.id, first, options, request.id).catch(() => {});
          }).catch(() => {});
          // Give the lightweight prefix a turn before parsing the whole document.
          if (options.color === 'mono') await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        html = await printHTML(snapshot.content, snapshot.title, host, options, signal, false, selection);
        if (source === this.preparedSource && html.length <= 2 * 1024 * 1024) { this.prepared.set(key, html); if (this.prepared.size > 4) this.prepared.delete(this.prepared.keys().next().value!); }
      }
      if (generation !== this.generation || !this.dialog.open) return;
      const result = await window.moye.previewPdf(snapshot.id, html, options, request.id);
      if (generation !== this.generation || !this.dialog.open) return;
      request.final = true;
      if (!result.ok) { if (!result.canceled) throw new Error(result.message ?? '无法生成 PDF'); return; }
      if (await this.displayPdf(result.bytes, generation)) {
        this.id = result.previewId; this.dialog.dataset.previewId = this.id; this.get('#print-page-count').textContent = `${this.pdf!.numPages} 页`;
        if (result.missingImages) this.message(`${result.missingImages} 张图片不可用，已在原位置标注。`);
        this.finishBusy(); this.get<HTMLButtonElement>('#print-save').disabled = this.selectedScope() && !this.selection; this.get<HTMLSelectElement>('#print-zoom').disabled = false;
      }
    } catch (error) { if (generation === this.generation && this.dialog.open) { this.message(`预览失败：${(error as Error).message}`); this.finishBusy(); } }
  }
  private message(text: string) { this.get('#print-status').textContent = text; this.get('#print-status').hidden = !text; }
  private async displayPdf(bytes: Uint8Array, generation: number) {
    this.clearPdf(true);
    const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), worker: this.worker }); this.loading = loading;
    const pdf = await loading.promise;
    if (this.loading !== loading || generation !== this.generation || !this.dialog.open) { await loading.destroy(); return false; }
    this.pdf = pdf;
    if (this.copybook) {
      const snapshot = this.inputDocument(), scope = this.selectedScope() ? this.selection : undefined;
      let text = '';
      for (let number = 1; number <= pdf.numPages; number++) {
        const content = await (await pdf.getPage(number)).getTextContent();
        if (this.pdf !== pdf || generation !== this.generation) return false;
        // The bottom margin contains the document title and page number, not source text.
        content.items = content.items.filter(item => 'str' in item && item.transform[5] > 30);
        const offsets = content.items.map(item => { const offset = text.length; if ('str' in item) text += item.str; return offset; });
        this.textPages.set(number, { content, offsets });
      }
      this.selectionMap = mapCopybookSelection(snapshot.content, text, scope);
      this.printedSnapshot = { ...snapshot };
    }
    return await this.paintPages() && generation === this.generation && this.dialog.open;
  }
  private finishBusy() { this.get('#print-busy').hidden = true; this.get('#print-save').textContent = '保存 PDF…'; }
  private close() {
    const returnFocus = this.returnFocus; this.returnFocus = undefined;
    // Native dialog.close() queues its close event after the dialog is hidden.
    // Revoke the preview before that boundary so old tokens cannot still save.
    this.dispose(); this.dialog.close(); returnFocus?.();
  }
  private dispose() { this.fontPicker.dispose(); this.latinFontPicker.dispose(); this.generation++; clearTimeout(this.timer); this.request?.abort.abort(); this.clearPdf(); this.worker?.destroy(); this.worker = undefined; this.request = undefined; this.id = ''; delete this.dialog.dataset.previewId; void window.moye.releasePdf(); }
  private clearPdf(preservePages = false) {
    this.paintGeneration++;
    this.pendingSelection = undefined; this.selectionMap = undefined; this.printedSnapshot = undefined;
    this.get<HTMLButtonElement>('#copybook-use-selection').disabled = true;
    this.textPages.clear(); for (const layer of this.textRenders) layer.cancel(); this.textRenders.clear();
    this.observer?.disconnect(); for (const task of this.renders.values()) task.cancel(); this.renders.clear();
    if (this.loading) void this.loading.destroy().catch(() => {}); this.loading = undefined; this.pdf = undefined; if (!preservePages) this.get('#print-pages').replaceChildren();
  }
  private async paintPages() {
    const pdf = this.pdf;
    if (!pdf) return false;
    const painting = ++this.paintGeneration, generation = this.generation;
    const current = () => this.pdf === pdf && painting === this.paintGeneration;
    this.observer?.disconnect();
    for (const render of this.renders.values()) render.cancel();
    this.renders.clear();
    for (const layer of this.textRenders) layer.cancel(); this.textRenders.clear();
    this.pendingSelection = undefined; this.get<HTMLButtonElement>('#copybook-use-selection').disabled = true;
    const pages = this.get('#print-pages');
    const first = await pdf.getPage(1);
    if (!current()) return false;
    const scrollTop = pages.scrollTop;
    const previous = new Map([...pages.querySelectorAll<HTMLCanvasElement>('canvas[data-ready=true]')].map(canvas => [Number(canvas.parentElement?.dataset.page), canvas]));
    const base = first.getViewport({ scale: 1 }), zoom = this.get<HTMLSelectElement>('#print-zoom').value;
    const scale = zoom === 'fit' ? Math.min(2, Math.max(.2, (pages.clientWidth - 52) / base.width)) : Number(zoom) * 96 / 72;
    const viewport = first.getViewport({ scale });
    const clearCanvas = (canvas: HTMLCanvasElement) => { canvas.remove(); canvas.width = canvas.height = 0; };
    const draw = async (element: HTMLElement) => {
      const number = Number(element.dataset.page), canvas = document.createElement('canvas');
      element.append(canvas);
      let task: pdfjs.RenderTask | undefined;
      try {
        const page = await pdf.getPage(number);
        if (!current() || !canvas.isConnected) return false;
        const view = page.getViewport({ scale }), ratio = devicePixelRatio;
        canvas.width = Math.ceil(view.width * ratio); canvas.height = Math.ceil(view.height * ratio);
        canvas.style.width = `${view.width}px`; canvas.style.height = `${view.height}px`;
        task = page.render({ canvas, viewport: view, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] });
        this.renders.set(number, task);
        await task.promise;
        if (current() && canvas.isConnected) {
          canvas.dataset.ready = 'true'; canvas.dataset.generation = String(generation);
          element.querySelectorAll<HTMLCanvasElement>('canvas[data-previous]').forEach(clearCanvas);
          const text = this.textPages.get(number);
          if (text && !element.querySelector('.copybook-text-layer')) {
            const container = document.createElement('div'); container.className = 'copybook-text-layer';
            container.style.setProperty('--total-scale-factor', String(scale));
            element.append(container);
            const layer = new pdfjs.TextLayer({ textContentSource: text.content, container, viewport: view });
            this.textRenders.add(layer);
            try {
              await layer.render();
              if (!current()) return false;
              layer.textDivs.forEach((div, index) => { div.dataset.textOffset = String(text.offsets[index]); });
              container.dataset.ready = 'true';
            } finally { this.textRenders.delete(layer); }
          }
          return true;
        }
      } catch (error) {
        if ((error as Error).name !== 'RenderingCancelledException' && current() && canvas.isConnected) {
          this.message(`页面预览失败：${(error as Error).message}`); this.finishBusy();
        }
      } finally {
        if (task && this.renders.get(number) === task) this.renders.delete(number);
      }
      return false;
    };
    const fragment = document.createDocumentFragment();
    for (let number = 1; number <= pdf.numPages; number++) {
      const element = document.createElement('div'); element.className = 'print-page'; element.dataset.page = String(number); element.setAttribute('aria-label', `第 ${number} 页`);
      element.style.width = `${viewport.width}px`; element.style.height = `${viewport.height}px`;
      const old = previous.get(number);
      if (old && Math.abs(parseFloat(old.style.width) - viewport.width) < 1 && Math.abs(parseFloat(old.style.height) - viewport.height) < 1) {
        old.dataset.previous = 'true'; element.append(old); previous.delete(number);
      }
      fragment.append(element);
    }
    for (const canvas of previous.values()) clearCanvas(canvas);
    pages.replaceChildren(fragment);
    pages.scrollTop = scrollTop;
    const near = new Set<HTMLElement>();
    let drawing = true;
    const drawNext = async () => {
      if (drawing || !current()) return;
      const needed = [...near].filter(element => !element.querySelector('canvas:not([data-previous])'));
      const offset = pages.getBoundingClientRect().top;
      const next = needed.sort((a, b) => Math.abs(a.getBoundingClientRect().top - offset) - Math.abs(b.getBoundingClientRect().top - offset))[0];
      if (!next) return;
      drawing = true;
      await draw(next);
      drawing = false;
      void drawNext();
    };
    const observer = new IntersectionObserver(entries => {
      if (!current()) return;
      for (const entry of entries) {
        const element = entry.target as HTMLElement;
        if (entry.isIntersecting) near.add(element);
        else {
          near.delete(element);
          this.renders.get(Number(element.dataset.page))?.cancel();
          element.querySelectorAll<HTMLCanvasElement>('canvas').forEach(clearCanvas);
        }
      }
      void drawNext();
    }, { root: pages, rootMargin: `${Math.min(1200, viewport.height + 24)}px 0px` });
    this.observer = observer;
    const top = pages.getBoundingClientRect().top;
    const lead = [...pages.children].find(element => element.getBoundingClientRect().bottom > top) ?? pages.firstElementChild;
    const ready = await draw(lead as HTMLElement);
    if (!current()) return false;
    drawing = false;
    for (const element of pages.children) observer.observe(element);
    return ready;
  }
  private updateFontSample() {
    const sample = this.get('#copybook-font-sample');
    sample.style.fontFamily = `"${this.latinFontPicker.value() || this.fontPicker.value()}"`;
  }
  private captureSelection() {
    if (!this.dialog.open || !this.copybook || !this.selectionMap) return;
    const range = selectedPdfText(this.get('#print-pages'));
    this.pendingSelection = range ? this.selectionMap(range.from, range.to) : undefined;
    this.get<HTMLButtonElement>('#copybook-use-selection').disabled = !this.pendingSelection;
  }
  private async save() {
    if (!this.id || this.get<HTMLButtonElement>('#print-save').disabled) return;
    const id = this.id, generation = this.generation;
    const current = () => this.dialog.open && this.generation === generation && this.id === id;
    this.get<HTMLButtonElement>('#print-save').disabled = true;
    try {
      const result = await window.moye.savePdf(id, { ...this.preferences.fonts });
      if (!current()) return;
      if (result.ok) this.close();
      else { this.get<HTMLButtonElement>('#print-save').disabled = false; if (!result.canceled) this.message(result.message ?? '无法保存 PDF'); }
    } catch (error) {
      if (!current()) return;
      this.message((error as Error).message); this.get<HTMLButtonElement>('#print-save').disabled = false;
    }
  }
}
