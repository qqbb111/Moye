import { EditorState, StateEffect, StateField, Prec, EditorSelection, Compartment, ChangeSet, type ChangeDesc, type Extension } from '@codemirror/state';
import { EditorView, Decoration, WidgetType, keymap, drawSelection, dropCursor, rectangularSelection, highlightActiveLine, lineNumbers, type DecorationSet } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap, indentWithTab, undo, redo, selectLine, isolateHistory, invertedEffects } from '@codemirror/commands';
import { markdown, markdownLanguage, insertNewlineContinueMarkup, deleteMarkupBackward } from '@codemirror/lang-markdown';
import { autocompletion, type CompletionContext } from '@codemirror/autocomplete';
import { languages } from '@codemirror/language-data';
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, getIndentUnit } from '@codemirror/language';
import { search, searchKeymap, openSearchPanel } from '@codemirror/search';
import katex from 'katex';
import DOMPurify from 'dompurify';
import { parseMarkdown, editParagraph, walk, startOf, endOf, plainText, headings, tableRows, serializeTable, type MarkdownNode } from './markdown';
import { vscodeHighlightStyle } from './code-highlighting';
import { attachGithubHighlighting, githubTokens, tokenizeGithub } from './github-highlighting';
import { copyIcon, checkIcon } from './code-icons';
import { icon, type IconName } from './icons';
import { textEdits, toggleMarkup, clearMarkup, tidyChineseMarkdown } from '../shared/markdown-tools';
import { ARROWS, arrowLatex, type Arrow } from './arrows';
import type { Theme } from '../shared/branding';
import { decorateSectionHeading, sectionHeadingChildren, sectionHeadingPresentation } from './terracotta-heading';

const sourceEffect = StateEffect.define<boolean>();
const compositionEffect = StateEffect.define<boolean>();
const compositionField = StateField.define({ create: () => false, update(value, transaction) { for (const effect of transaction.effects) if (effect.is(compositionEffect)) value = effect.value; return value; } });
type ParagraphBreak = { from: number; to: number };
const paragraphBreakEffect = StateEffect.define<ParagraphBreak>();
function mapParagraphBreaks(value: readonly ParagraphBreak[], changes: ChangeDesc) {
  return value.map(range => ({ from: changes.mapPos(range.from, 1), to: changes.mapPos(range.to, -1) })).filter(range => range.to - range.from === 2);
}
const restoreParagraphBreaks = StateEffect.define<readonly ParagraphBreak[]>({ map: mapParagraphBreaks });
// Remember only separators inserted by Enter, so pre-existing blank lines keep
// their normal deletion behavior. History restores this metadata with the text.
const paragraphBreaks = StateField.define<readonly ParagraphBreak[]>({
  create: () => [],
  update(value, transaction) {
    if (!transaction.docChanged && !transaction.effects.some(effect => effect.is(paragraphBreakEffect) || effect.is(restoreParagraphBreaks))) return value;
    let result = transaction.docChanged ? mapParagraphBreaks(value, transaction.changes) : value;
    for (const effect of transaction.effects) {
      if (effect.is(restoreParagraphBreaks)) result = effect.value;
      if (effect.is(paragraphBreakEffect)) result = [...result, effect.value];
    }
    return result.filter(range => range.to - range.from === 2 && transaction.newDoc.sliceString(range.from, range.to) === '\n\n');
  },
  provide: field => invertedEffects.of(transaction => transaction.docChanged && (transaction.startState.field(field).length !== transaction.state.field(field).length || transaction.effects.some(effect => effect.is(paragraphBreakEffect) || effect.is(restoreParagraphBreaks)))
    ? [restoreParagraphBreaks.of(transaction.startState.field(field))] : []),
});
type CellCursor = { from: number; row: number; column: number; anchor: number; head: number; value: string };
const tableEditEffect = StateEffect.define<{ before: CellCursor; after: CellCursor }>({ map(value, changes) {
  const map = (cursor: CellCursor) => ({ ...cursor, from: changes.mapPos(cursor.from, -1) });
  return { before: map(value.before), after: map(value.after) };
} });
const tableCursor = StateField.define<CellCursor | null>({
  create: () => null,
  update(value, transaction) {
    let cursor = transaction.docChanged ? null : value;
    for (const effect of transaction.effects) if (effect.is(tableEditEffect)) cursor = effect.value.after;
    return cursor;
  },
  provide: () => invertedEffects.of(transaction => transaction.effects.filter(effect => effect.is(tableEditEffect)).reverse().map(effect => tableEditEffect.of({ before: effect.value.after, after: effect.value.before }))),
});

function nativeSelection(field: HTMLElement) {
  const selection = window.getSelection();
  const offset = (node: Node | null, at: number) => {
    if (!node || !field.contains(node)) return 0;
    const range = document.createRange(); range.selectNodeContents(field); range.setEnd(node, at); return range.toString().length;
  };
  return { anchor: offset(selection?.anchorNode ?? null, selection?.anchorOffset ?? 0), head: offset(selection?.focusNode ?? null, selection?.focusOffset ?? 0) };
}
function restoreNativeSelection(field: HTMLElement, anchor: number, head: number) {
  if (!field.firstChild) field.append(document.createTextNode(''));
  const node = field.firstChild!, length = node.textContent?.length ?? 0;
  window.getSelection()?.setBaseAndExtent(node, Math.max(0, Math.min(length, anchor)), node, Math.max(0, Math.min(length, head)));
}
const emoji: Record<string, string> = { smile: '😄', smiling: '😊', grin: '😁', laughing: '😆', joy: '😂', heart: '❤️', blush: '😊', wink: '😉', cry: '😢', sob: '😭', angry: '😠', thinking: '🤔', thinking_face: '🤔', sunglasses: '😎', star: '⭐', sparkles: '✨', fire: '🔥', rocket: '🚀', tada: '🎉', warning: '⚠️', check: '✅', white_check_mark: '✅', x: '❌', thumbsup: '👍', '+1': '👍', thumbsdown: '👎', '-1': '👎', clap: '👏', pray: '🙏', eyes: '👀', memo: '📝', book: '📖', bulb: '💡', computer: '💻', bug: '🐛', coffee: '☕', apple: '🍎', penguin: '🐧', cat: '🐱', dog: '🐶', flag_cn: '🇨🇳', cn: '🇨🇳', ok_hand: '👌', muscle: '💪', 100: '💯' };
function completeEmoji(context: CompletionContext) {
  const match = context.matchBefore(/:[a-z_0-9+-]*/); if (!match || (!context.explicit && match.text.length < 2)) return null;
  return { from: match.from, options: Object.entries(emoji).map(([name, value]) => ({ label: `:${name}:`, detail: value, apply: `:${name}:`, type: 'text' })), validFor: /^:[a-z_0-9+-]*$/ };
}
export const sourceField = StateField.define({ create: () => false, update(value, transaction) { for (const effect of transaction.effects) if (effect.is(sourceEffect)) value = effect.value; return value; } });
export type Host = { id: string; media: (url: string) => string; link: (url: string) => void; changed: (value: string) => void; theme?: () => Theme; codeWrap?: () => boolean; setCodeWrap?: (value: boolean) => void; workbuddy?: () => boolean; githubDark?: () => boolean; highlightWithEquals?: () => boolean };

// Continuation lines keep a little more indent than the original code line.
const hangingCodeIndent = EditorView.decorations.compute(['doc'], state => {
  const ranges = [];
  for (let number = 1; number <= state.doc.lines; number++) {
    const row = state.doc.line(number); let columns = 0;
    for (const character of /^\s*/.exec(row.text)![0]) columns += character === '\t' ? state.tabSize - columns % state.tabSize : 1;
    const indent = Math.min(columns + 2, 40);
    ranges.push(Decoration.line({ attributes: { style: `padding-left:${indent}ch!important;text-indent:-${indent}ch` } }).range(row.from));
  }
  return Decoration.set(ranges);
});
type Context = { node: MarkdownNode; from: number; to: number; source: string; host: Host; signature?: string };
type BlockLayout = { height: number };
const widgetEditors = new WeakMap<HTMLElement, EditorView>();
function widgetAt(view: EditorView, position: number) {
  return [...view.contentDOM.querySelectorAll<HTMLElement>('.md-block')].find(root => Number(root.dataset.from) <= position && position <= Number(root.dataset.to));
}
function blockBodyStart(root: HTMLElement) {
  const context = (root as any).context as Context;
  return context.from + context.source.indexOf('\n') + 1;
}
function codeToSource(view: EditorView, root: HTMLElement, code: EditorView, position: number) {
  const line = code.state.doc.lineAt(position);
  const first = view.state.doc.lineAt(blockBodyStart(root)).number;
  const raw = view.state.doc.line(Math.min(view.state.doc.lines, first + line.number - 1));
  const prefix = raw.text.endsWith(line.text) ? raw.length - line.length : 0;
  return Math.min(raw.to, raw.from + prefix + position - line.from);
}
function sourceToCode(view: EditorView, root: HTMLElement, code: EditorView, position: number) {
  const body = blockBodyStart(root);
  const raw = view.state.doc.lineAt(Math.max(body, position));
  const number = Math.min(code.state.doc.lines, raw.number - view.state.doc.lineAt(body).number + 1);
  const line = code.state.doc.line(number);
  const prefix = raw.text.endsWith(line.text) ? raw.length - line.length : 0;
  return line.from + Math.max(0, Math.min(line.length, position - raw.from - prefix));
}
type ViewportAnchor = { position: number; offset: number; atTop?: boolean; wrapped?: boolean; block?: boolean };
function firstVisibleElement(view: EditorView, y: number) {
  // Read the currently painted lines before CodeMirror measures the new viewport.
  const elements = Array.from(view.contentDOM.children).filter(element => element.matches('.cm-line, .md-widget'));
  return elements.find(element => element.getBoundingClientRect().bottom > y) ?? elements.at(-1);
}
function textViewportAnchor(view: EditorView, element: Element, y: number): ViewportAnchor {
  const rect = element.getBoundingClientRect();
  const from = view.posAtDOM(element);
  if (y >= rect.top + view.defaultLineHeight) {
    const range = document.caretRangeFromPoint(rect.left + 1, y);
    if (range && element.contains(range.startContainer)) {
      const position = view.posAtDOM(range.startContainer, range.startOffset);
      const coordinates = range.getBoundingClientRect();
      if (position > from && coordinates.height) return { position, offset: coordinates.top - (y - 1), wrapped: true };
    }
  }
  return { position: from, offset: rect.top - (y - 1) };
}
function tableRowPositions(root: HTMLElement) {
  const context = (root as any).context as Context;
  const table = root.querySelector<HTMLTableElement>('.table-content > table');
  return Array.from(table?.rows ?? [], (row, index) => {
    const node = context.node.children?.[index];
    return { row, position: node ? startOf(node) : context.from };
  });
}
function viewportAnchor(view: EditorView): ViewportAnchor {
  if (view.scrollDOM.scrollTop <= 1) return { position: 0, offset: 0, atTop: true };
  const top = view.scrollDOM.getBoundingClientRect().top;
  const y = top + 1, element = firstVisibleElement(view, y);
  if (!element) return { position: view.elementAtHeight(y - view.documentTop).from, offset: 0 };
  const root = element.querySelector<HTMLElement>('.md-block');
  if (!root) return textViewportAnchor(view, element, y);
  const code = widgetEditors.get(root);
  if (code && y >= code.documentTop) {
    const line = firstVisibleElement(code, y);
    if (line) {
      const anchor = textViewportAnchor(code, line, y);
      return { ...anchor, position: codeToSource(view, root, code, anchor.position) };
    }
  }
  if (root.classList.contains('md-table')) {
    const entry = tableRowPositions(root).find(({ row }) => row.getBoundingClientRect().bottom > y);
    if (entry) return { position: entry.position, offset: entry.row.getBoundingClientRect().top - top };
  }
  return { position: Number(root.dataset.from), offset: root.getBoundingClientRect().top - top, block: true };
}
function textPositionTop(view: EditorView, position: number, wrapped?: boolean) {
  const coordinates = view.coordsAtPos(position);
  if (wrapped && coordinates) return coordinates.top;
  const { node } = view.domAtPos(position);
  const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line');
  if (line?.parentElement === view.contentDOM) return line.getBoundingClientRect().top;
  return coordinates?.top ?? view.documentTop + view.lineBlockAt(position).top;
}
function viewportPositionTop(view: EditorView, anchor: ViewportAnchor) {
  const { position, wrapped, block } = anchor;
  const root = widgetAt(view, position);
  if (!root) return textPositionTop(view, position, wrapped);
  if (block) return root.getBoundingClientRect().top;
  const code = widgetEditors.get(root);
  if (code && position >= blockBodyStart(root)) return textPositionTop(code, sourceToCode(view, root, code, position), wrapped);
  if (root.classList.contains('md-table')) {
    const entry = tableRowPositions(root).reverse().find(row => row.position <= position);
    if (entry) return entry.row.getBoundingClientRect().top;
  }
  return root.getBoundingClientRect().top;
}
function focusEmbedded(view: EditorView, position: number) {
  const focus = () => {
    if (view.state.field(sourceField)) return true;
    const root = [...view.dom.querySelectorAll<HTMLElement>('.md-block')].find(root => Number(root.dataset.from) <= position && Number(root.dataset.to) >= position); if (!root) return false;
    const code = widgetEditors.get(root); if (code) { code.focus(); return true; }
    const field = root.querySelector('textarea') ?? root.querySelector<HTMLElement>('th,td'); field?.focus(); return !!field;
  };
  if (!focus()) requestAnimationFrame(focus);
}
function enterAfter(view: EditorView, to: number) {
  const suffix = view.state.sliceDoc(to), existing = /^\n*/.exec(suffix)![0].length;
  const insert = '\n'.repeat(Math.max(0, (suffix.length > existing ? 4 : 2) - existing));
  view.dispatch({ changes: insert ? { from: to, insert } : undefined, selection: { anchor: to + 2 }, annotations: isolateHistory.of('full'), scrollIntoView: true }); view.focus();
}
function focusCodeEdge(root: HTMLElement, forward: boolean, x?: number) {
  const code = widgetEditors.get(root);
  if (!code) return;
  let position = forward ? 0 : code.state.doc.length;
  const edge = code.coordsAtPos(position);
  if (x !== undefined && edge) position = code.posAtCoords({ x, y: (edge.top + edge.bottom) / 2 }) ?? position;
  code.dispatch({ selection: { anchor: position }, scrollIntoView: true }); code.focus();
}
function focusCodeLanguage(root: HTMLElement) {
  const input = root.querySelector<HTMLInputElement>('.code-toolbar input')!;
  input.focus(); input.setSelectionRange(input.value.length, input.value.length);
}
function cellCaretRect(cell: HTMLElement, offset: number) {
  if (!cell.firstChild) return null;
  const range = document.createRange();
  range.setStart(cell.firstChild, Math.min(offset, cell.firstChild.textContent?.length ?? 0)); range.collapse(true);
  const rect = range.getBoundingClientRect(); return rect.height ? rect : null;
}
function focusTableCell(cell: HTMLElement, forward: boolean, x?: number) {
  cell.focus(); cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const offset = forward ? 0 : (cell.textContent?.length ?? 0);
  restoreNativeSelection(cell, offset, offset);
  const edge = cellCaretRect(cell, offset);
  if (x !== undefined && edge) {
    const box = cell.getBoundingClientRect(), point = Math.max(box.left + 2, Math.min(box.right - 2, x));
    const range = document.caretRangeFromPoint(point, (edge.top + edge.bottom) / 2);
    if (range && cell.contains(range.startContainer)) { const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); }
  }
}
function tableCellEdge(cell: HTMLElement, forward: boolean) {
  const selection = window.getSelection()!;
  // A soft-wrap boundary has two visual carets at the same text offset.
  // Native line-boundary movement retains that affinity; DOM Range coordinates
  // alone can report the previous line and incorrectly leave the cell.
  selection.modify('extend', forward ? 'forward' : 'backward', 'lineboundary');
  const position = nativeSelection(cell).head, rect = selection.getRangeAt(0).getBoundingClientRect();
  const edge = position === (forward ? (cell.textContent?.length ?? 0) : 0);
  if (forward) selection.collapseToStart(); else selection.collapseToEnd();
  return { edge, x: rect.height ? (forward ? rect.left : rect.right) : undefined };
}
function focusEditableBlock(root: HTMLElement, forward: boolean, x?: number) {
  if (widgetEditors.has(root)) { if (forward) focusCodeLanguage(root); else focusCodeEdge(root, false, x); return true; }
  const table = root.querySelector<HTMLTableElement>('.table-content > table');
  const row = table?.rows[forward ? 0 : table.rows.length - 1];
  if (!row) return false;
  const cells = Array.from(row.cells);
  const cell = x === undefined ? cells[0] : cells.reduce((best, cell) => {
    const distance = (element: HTMLElement) => { const box = element.getBoundingClientRect(); return Math.max(box.left - x, x - box.right, 0); };
    return distance(cell) < distance(best) ? cell : best;
  });
  focusTableCell(cell, forward, x); return true;
}
function leaveBlock(root: HTMLElement, outer: EditorView, forward: boolean, x?: number) {
  const context = (root as any).context as Context, doc = outer.state.doc;
  const boundary = forward ? context.to : context.from;
  const line = doc.lineAt(boundary).number + (forward ? 1 : -1);
  if (line < 1) {
    outer.dispatch({ changes: { from: 0, insert: '\n\n' }, selection: { anchor: 0 }, annotations: isolateHistory.of('full'), scrollIntoView: true }); outer.focus();
  } else if (line > doc.lines) enterAfter(outer, boundary);
  else {
    const row = doc.line(line), position = forward ? row.from : row.to;
    const neighbor = widgetAt(outer, position);
    if (neighbor && neighbor !== root && focusEditableBlock(neighbor, forward, x)) return;
    outer.dispatch({ selection: { anchor: position }, scrollIntoView: true }); outer.focus();
  }
}
function editableCode(node: MarkdownNode, source: string) {
  return node.type === 'code' && source.includes('\n') && /^\s*(`{3,}|~{3,})/.test(source) && /\n\s*(`{3,}|~{3,})\s*$/.test(source);
}
function enterBlockFromProse(view: EditorView, ast: MarkdownNode, forward: boolean) {
  const selection = view.state.selection.main;
  if (!view.hasFocus || view.state.field(sourceField) || view.compositionStarted || view.state.field(compositionField) || !selection.empty || view.state.selection.ranges.length !== 1) return false;
  const next = view.moveVertically(selection, forward);
  const node = ast.children?.find(node => (forward
    ? selection.head < startOf(node) && next.head >= startOf(node)
    : selection.head > endOf(node) && next.head <= endOf(node)) && (node.type === 'table' || editableCode(node, view.state.sliceDoc(startOf(node), endOf(node)))));
  if (!node) return false;
  const position = forward ? startOf(node) : endOf(node), x = view.coordsAtPos(selection.head)?.left;
  const focus = () => {
    const root = widgetAt(view, position);
    return !!root && focusEditableBlock(root, forward, x);
  };
  if (!focus()) {
    // A tall, virtualized block may need to enter the viewport before its
    // embedded editor exists. Selection-only dispatch leaves Markdown intact.
    view.dispatch({ selection: { anchor: position }, scrollIntoView: true });
    const doc = view.state.doc;
    requestAnimationFrame(() => { if (view.dom.isConnected && view.hasFocus && view.state.doc === doc && view.state.selection.main.head === position) focus(); });
  }
  return true;
}
function renderArrow(arrow: Arrow) {
  const element = document.createElement('span'); element.className = 'md-arrow'; element.dataset.arrow = arrow.symbol;
  element.setAttribute('role', 'math');
  element.setAttribute('aria-label', [ARROWS[arrow.symbol].name, arrow.above && `上方：${arrow.above}`, arrow.below && `下方：${arrow.below}`].filter(Boolean).join('，'));
  element.innerHTML = katex.renderToString(arrowLatex(arrow), { throwOnError: false, strict: 'ignore', trust: false });
  return element;
}
export function renderNode(node: MarkdownNode, host: Host): Node {
  if (node.type === 'inlineArrow' && node.arrow) return renderArrow(node.arrow);
  if (node.type === 'text') { const text = node.value ?? ''; if (!/==[^=\n]+==/.test(text)) return document.createTextNode(text); const fragment = document.createDocumentFragment(); let previous = 0; for (const match of text.matchAll(/==([^=\n]+)==/g)) { fragment.append(document.createTextNode(text.slice(previous, match.index))); const mark = document.createElement('mark'); mark.className = 'md-highlight'; mark.textContent = match[1]; fragment.append(mark); previous = match.index! + match[0].length; } fragment.append(document.createTextNode(text.slice(previous))); return fragment; }
  if (node.type === 'html') { const span = document.createElement('span'); span.innerHTML = DOMPurify.sanitize(node.value ?? ''); return span; }
  if (node.type === 'inlineMath' || node.type === 'math') { const span = document.createElement('span'); span.innerHTML = katex.renderToString(node.value ?? '', { throwOnError: false, displayMode: node.type === 'math', strict: 'ignore', trust: false }); return span; }
  if (node.type === 'image') { const image = document.createElement('img'); image.src = host.media(node.url ?? ''); image.alt = node.alt ?? ''; return image; }
  if (node.type === 'footnoteReference') { const sup = document.createElement('sup'); sup.textContent = node.identifier ?? ''; return sup; }
  const tags: Record<string, string> = { strong: 'strong', emphasis: 'em', delete: 'del', inlineCode: 'code', link: 'a', paragraph: 'p', break: 'br', list: node.ordered ? 'ol' : 'ul', listItem: 'li', blockquote: 'blockquote', sectionSubtitle: 'small', sectionGroup: 'span' };
  const element = document.createElement(tags[node.type] ?? 'span');
  if (node.type === 'list' && node.ordered) (element as HTMLOListElement).start = node.start ?? 1;
  if (node.type === 'link') { (element as HTMLAnchorElement).href = node.url ?? ''; element.onclick = event => { event.preventDefault(); host.link(node.url ?? ''); }; }
  if (node.value) element.textContent = node.value; else appendChildren(element, node.children ?? [], host);
  return element;
}
function appendChildren(parent: Element, children: MarkdownNode[], host: Host) {
  const stack: Element[] = [parent];
  for (const child of children) {
    const tag = child.type === 'html' ? /^<(\/)?(u|sub|sup|mark)>$/i.exec(child.value ?? '') : null;
    if (tag && !tag[1]) { const element = document.createElement(tag[2]); stack[stack.length - 1].append(element); stack.push(element); }
    else if (tag?.[1] && stack.length > 1) stack.pop();
    else stack[stack.length - 1].append(renderNode(child, host));
  }
}
export function renderHeading(node: MarkdownNode, host: Host): HTMLElement {
  const heading = document.createElement(`h${node.depth ?? 1}`);
  appendChildren(heading, node.depth === 2 ? sectionHeadingChildren(node) : node.children ?? [], host);
  if (host.theme?.() === 'terracotta') decorateSectionHeading(heading);
  return heading;
}
class InlineWidget extends WidgetType {
  constructor(readonly kind: string, readonly content: string, readonly host: Host) { super(); }
  eq(other: InlineWidget) { return other.kind === this.kind && other.content === this.content; }
  toDOM() {
    if (this.kind === 'arrow') { const element = renderArrow(JSON.parse(this.content)); element.title = '点击编辑箭头'; return element; }
    const element = document.createElement('span'); element.className = `md-${this.kind}`;
    if (this.kind === 'math') element.innerHTML = katex.renderToString(this.content, { throwOnError: false, strict: 'ignore', trust: false });
    else if (this.kind === 'image') { const [url, alt] = JSON.parse(this.content); const image = document.createElement('img'); image.src = this.host.media(url); image.alt = alt; element.append(image); }
    else if (this.kind === 'footnote') { const [label, detail] = JSON.parse(this.content); element.textContent = label; element.title = detail; }
    else element.textContent = this.content;
    if (this.kind === 'list-number') element.dataset.listMarker = this.content;
    return element;
  }
  ignoreEvent() { return false; }
}
class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly position: number) { super(); }
  eq(other: TaskWidget) { return other.checked === this.checked && other.position === this.position; }
  toDOM(view: EditorView) {
    const input = document.createElement('input'); input.type = 'checkbox'; input.checked = this.checked; input.className = 'md-checkbox'; input.setAttribute('aria-label', '切换任务完成状态');
    input.onclick = event => { event.stopPropagation(); view.dispatch({ changes: { from: this.position, to: this.position + 3, insert: this.checked ? '[ ]' : '[x]' } }); }; return input;
  }
  ignoreEvent() { return true; }
}
class BlockWidget extends WidgetType {
  constructor(readonly context: Context, readonly kind: string, readonly layout: BlockLayout = { height: -1 }) { super(); }
  get estimatedHeight() { return this.layout.height; }
  eq(other: BlockWidget) { return this.kind === other.kind && this.context.signature === other.context.signature && this.context.source === other.context.source && this.context.from === other.context.from && this.context.host.id === other.context.host.id; }
  toDOM(view: EditorView) {
    const root = document.createElement('div'); root.className = `md-block md-${this.kind}`; (root as any).context = this.context;
    root.dataset.from = String(this.context.from); root.dataset.to = String(this.context.to);
    if (this.kind === 'code') this.code(root, view);
    else if (this.kind === 'table') this.table(root, view);
    else if (this.kind === 'math') {
      const result = document.createElement('div'); result.className = 'math-result'; result.innerHTML = katex.renderToString(this.context.node.value ?? '', { displayMode: true, throwOnError: false, strict: 'ignore', trust: false });
      const input = document.createElement('textarea'); input.className = 'math-input'; input.value = this.context.node.value ?? ''; input.setAttribute('aria-label', 'LaTeX 公式');
      input.addEventListener('input', () => { result.innerHTML = katex.renderToString(input.value, { displayMode: true, throwOnError: false, strict: 'ignore', trust: false }); const ctx: Context = (root as any).context; view.dispatch({ changes: { from: ctx.from, to: ctx.to, insert: `$$\n${input.value}\n$$` } }); }); root.append(result, input);
    } else if (this.kind === 'toc') {
      const title = document.createElement('div'); title.className = 'toc-title'; title.textContent = '目录'; root.append(title);
      for (const heading of headings(view.state.doc.toString())) { const button = document.createElement('button'); button.textContent = heading.text; button.style.paddingLeft = `${(heading.level - 1) * 18}px`; button.onclick = () => { view.dispatch({ selection: { anchor: heading.offset }, effects: EditorView.scrollIntoView(heading.offset, { y: 'start' }) }); view.focus(); }; root.append(button); }
    } else if (this.kind === 'image') root.append(renderNode(this.context.node, this.context.host));
    else if (this.kind === 'html') root.innerHTML = DOMPurify.sanitize(this.context.node.value ?? '');
    else if (this.kind === 'rule') root.append(document.createElement('hr'));
    else { const pre = document.createElement('pre'); pre.textContent = this.context.source; root.append(pre); }
    if (!['code', 'table', 'math', 'toc'].includes(this.kind)) root.ondblclick = () => { const ctx: Context = (root as any).context; view.dispatch({ selection: { anchor: ctx.from + 1 } }); view.focus(); };
    const frame = document.createElement('div'); frame.className = 'md-widget'; frame.append(root);
    (frame as any).blockLayout = this.layout;
    const observer = new ResizeObserver(entries => {
      const height = entries[0]?.borderBoxSize[0]?.blockSize;
      const layout = (frame as any).blockLayout as BlockLayout;
      if (Number.isFinite(height) && height > 0 && height !== layout.height) {
        layout.height = height;
        view.requestMeasure();
      }
    }); observer.observe(frame, { box: 'border-box' });
    (frame as any).disposeMeasure = () => observer.disconnect();
    root.addEventListener('load', () => view.requestMeasure(), true);
    root.addEventListener('error', () => view.requestMeasure(), true);
    return frame;
  }
  code(root: HTMLElement, outer: EditorView) {
    const ctx = this.context; const toolbar = document.createElement('div'); toolbar.className = 'code-toolbar';
    const language = document.createElement('input'); language.value = ctx.node.lang ?? ''; language.placeholder = '选择语言'; language.setAttribute('aria-label', '代码语言');
    const copy = document.createElement('button'); copy.className = 'code-copy'; copy.innerHTML = copyIcon; copy.title = '复制代码'; copy.setAttribute('aria-label', '复制代码'); let copyTimer: ReturnType<typeof setTimeout>;
    const wrap = document.createElement('button'); wrap.className = 'code-wrap'; wrap.innerHTML = icon('word-wrap'); wrap.title = '代码自动换行 Alt+Z'; wrap.setAttribute('aria-label', '代码自动换行'); wrap.onmousedown = event => event.preventDefault();
    const count = document.createElement('span'); count.className = 'code-lines';
    const wrapConfig = new Compartment(); let wrapping = !!ctx.host.codeWrap?.();
    const wrapExtensions = (enabled: boolean) => enabled ? [EditorView.lineWrapping, hangingCodeIndent] : [];
    const paintWrap = () => { wrap.setAttribute('aria-pressed', String(wrapping)); root.dataset.wrapping = String(wrapping); };
    const setWrap = (enabled: boolean) => { if (wrapping === enabled) return; wrapping = enabled; code.dispatch({ effects: wrapConfig.reconfigure(wrapExtensions(enabled)) }); paintWrap(); };
    const toggleWrap = () => { setWrap(!wrapping); ctx.host.setCodeWrap?.(wrapping); return true; }; wrap.onclick = toggleWrap; paintWrap();
    const updateCount = (state: EditorState) => { count.textContent = `${state.doc.lines} 行`; };
    copy.onmousedown = event => event.preventDefault();
    copy.onclick = () => { const editor = widgetEditors.get(root); void window.moye.clipboard('write', editor?.state.doc.toString() ?? '').then(() => { clearTimeout(copyTimer); copy.innerHTML = checkIcon; copy.dataset.copied = 'true'; copy.title = '已复制'; copy.setAttribute('aria-label', '已复制'); copyTimer = setTimeout(() => { copy.innerHTML = copyIcon; delete copy.dataset.copied; copy.title = '复制代码'; copy.setAttribute('aria-label', '复制代码'); }, 1500); }).catch(() => { copy.title = '复制失败，请重试'; }); };
    toolbar.append(language, count, wrap, copy); const content = document.createElement('div'); content.className = 'code-content'; root.append(toolbar, content);
    content.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) event.stopPropagation();
    }, true);
    let applying = false;
    const commit = (value: string) => {
      if (applying) return; const current: Context = (root as any).context;
      const fence = /^\s*(`{3,}|~{3,})/.exec(current.source)?.[1] ?? '```';
      const closing = fence[0].repeat(Math.max(fence.length, ...[...value.matchAll(new RegExp(`${fence[0]}+`, 'g'))].map(match => match[0].length + 1)));
      const replacement = `${closing}${language.value.trim()}\n${value}\n${closing}`;
      // Preserve viewport anchors inside long code blocks instead of replacing their whole range.
      const changes = textEdits(current.source, replacement).map(change => ({ ...change, from: change.from + current.from, to: change.to + current.from }));
      if (changes.length) outer.dispatch({ changes });
    };
    const languageConfig = new Compartment(); const gutterConfig = new Compartment(); let numbered = !!ctx.host.workbuddy?.();
    let github: ReturnType<typeof attachGithubHighlighting>;
    const moveOut = (view: EditorView, forward: boolean) => {
      const selection = view.state.selection.main;
      if (view.compositionStarted || !selection.empty || view.state.selection.ranges.length !== 1) return false;
      const caret = view.coordsAtPos(selection.head), edge = view.coordsAtPos(forward ? view.state.doc.length : 0);
      if (!caret || !edge || Math.abs(caret.top - edge.top) > 1) return false;
      if (forward) leaveBlock(root, outer, true, caret.left); else focusCodeLanguage(root);
      return true;
    };
    const extensions: Extension[] = [
      history(), drawSelection(), githubTokens, syntaxHighlighting(vscodeHighlightStyle), languageConfig.of([]),
      gutterConfig.of(numbered ? lineNumbers() : []), wrapConfig.of(wrapExtensions(wrapping)), bracketMatching(),
      keymap.of([{ key: 'Mod-Shift-z', run: redo }, { key: 'ArrowUp', run: view => moveOut(view, false) }, { key: 'ArrowDown', run: view => moveOut(view, true) }, indentWithTab, ...defaultKeymap, ...historyKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': '代码块编辑区', spellcheck: 'false' }),
      EditorView.scrollHandler.of((inner, range) => {
        const { from } = (root as any).context as Context;
        // A paste or redo can put the caret beyond the old widget. Flush the
        // pending outer layout before CodeMirror reveals it, or the document
        // anchors on the prose below and adds the height increase a second time.
        if (inner.lineBlockAt(range.head).bottom > outer.lineBlockAt(from).height) {
          outer.lineBlockAtHeight(outer.scrollDOM.scrollTop);
        }
        return false;
      }),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        updateCount(update.state);
        github?.refresh();
        // Conversely, undo or replacement can shrink the whole widget above
        // the viewport. Finish the inner reveal before the outer redraw drops it.
        if (update.heightChanged && update.transactions.some(tr => tr.scrollIntoView) &&
            root.getBoundingClientRect().bottom <= outer.scrollDOM.getBoundingClientRect().top) {
          update.view.coordsAtPos(update.state.selection.main.head);
        }
        commit(update.state.doc.toString());
      }),
    ];
    const code = new EditorView({ state: EditorState.create({ doc: ctx.node.value ?? '', extensions }), parent: content }); widgetEditors.set(root, code);
    github = attachGithubHighlighting(code, () => language.value);
    const setAppearance = (workbuddy: boolean, githubDark: boolean) => {
      if (numbered !== workbuddy) { numbered = workbuddy; code.dispatch({ effects: gutterConfig.reconfigure(workbuddy ? lineNumbers() : []) }); }
      root.dataset.githubDark = String(githubDark); github.setEnabled(githubDark);
    };
    (root as any).setCodeAppearance = setAppearance; (root as any).disposeGithub = github.destroy;
    setAppearance(numbered, !!ctx.host.githubDark?.());
    (root as any).setCodeWrap = setWrap; updateCount(code.state);
    if ((ctx.node.lang ?? '').toLowerCase() === 'mermaid') {
      root.classList.add('md-diagram'); const preview = document.createElement('div'); preview.className = 'diagram-preview'; root.prepend(preview); let sequence = 0; let timer: ReturnType<typeof setTimeout>;
      const draw = (value: string) => { const revision = ++sequence; clearTimeout(timer); timer = setTimeout(() => { void import('mermaid').then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: 'Open Sans, var(--wenkai-font), Microsoft YaHei UI, sans-serif' });
        try { const result = await mermaid.render(`diagram-${crypto.randomUUID()}`, value); if (revision === sequence && root.isConnected) preview.innerHTML = DOMPurify.sanitize(result.svg, { USE_PROFILES: { svg: true, svgFilters: true } }); }
        catch { if (revision === sequence) preview.textContent = '图表语法尚未完成，继续编辑代码即可。'; }
      }).catch(() => { preview.textContent = '图表暂时无法加载。'; }); }, 180); };
      draw(ctx.node.value ?? ''); const sync = (root as any).syncDiagram = draw;
      preview.onclick = () => { code.requestMeasure(); code.focus(); };
      root.onmouseenter = () => code.requestMeasure();
      (root as any).diagramDispose = () => { sequence++; clearTimeout(timer); };
      void sync;
    }
    let languageRevision = 0; let languageName = '';
    const syncLanguage = (name: string) => { name = name.trim().toLowerCase(); if (name === languageName) return; languageName = name; github.refresh(0); const revision = ++languageRevision; const selected = languages.find(item => item.name.toLowerCase() === name || item.alias.includes(name));
      if (!selected) { code.dispatch({ effects: languageConfig.reconfigure([]) }); return; }
      void selected.load().then(support => { if (revision === languageRevision && root.isConnected) code.dispatch({ effects: languageConfig.reconfigure(support) }); }).catch(() => {});
    };
    (root as any).syncLanguage = syncLanguage; syncLanguage(language.value);
    language.onchange = () => commit(code.state.doc.toString());
    let composingLanguage = false;
    language.addEventListener('compositionstart', () => { composingLanguage = true; });
    language.addEventListener('compositionend', () => { composingLanguage = false; });
    language.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || composingLanguage || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      // Commit before moving focus: changing e.g. cpp to mermaid replaces the
      // widget on blur, so focus the current widget rather than a detached one.
      const from = ((root as any).context as Context).from;
      commit(code.state.doc.toString());
      const current = widgetAt(outer, from);
      if (!current) return;
      if (event.key === 'ArrowDown') focusCodeEdge(current, true); else leaveBlock(current, outer, false);
    };
    (root as any).syncCode = (value: string) => { if (code.state.doc.toString() === value) return; applying = true; code.dispatch({ changes: { from: 0, to: code.state.doc.length, insert: value } }); applying = false; };
  }
  table(root: HTMLElement, outer: EditorView) {
    const toolbar = document.createElement('div'); toolbar.className = 'table-toolbar';
    toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '表格操作');
    const table = document.createElement('table');
    let rows = tableRows(this.context.source);
    let align = this.context.node.align ?? [];
    let header = this.context.node.header !== false;
    let currentRow = Math.min(1, rows.length - 1), currentCol = 0;
    let beforeInput: CellCursor | undefined, appliedCursor: CellCursor | null = null;
    const cursor = (cell: HTMLElement): CellCursor => ({ from: ((root as any).context as Context).from, row: Number(cell.dataset.row), column: Number(cell.dataset.col), ...nativeSelection(cell), value: cell.textContent ?? '' });
    const commit = (isolated = false, edit?: { before: CellCursor; after: CellCursor }) => {
      const ctx: Context = (root as any).context;
      const changes = textEdits(ctx.source, serializeTable(rows, align, header)).map(change => ({ ...change, from: change.from + ctx.from, to: change.to + ctx.from }));
      if (changes.length) outer.dispatch({ changes, effects: edit ? tableEditEffect.of(edit) : [], annotations: isolated ? isolateHistory.of('full') : undefined });
    };
    const group = () => {
      const element = document.createElement('div'); element.className = 'table-tool-group';
      toolbar.append(element); return element;
    };
    const action = (group: HTMLElement, label: string, title: string, handler: () => void, glyph?: IconName, text = label) => {
      const button = document.createElement('button'); button.type = 'button';
      if (glyph) button.innerHTML = icon(glyph);
      button.append(document.createTextNode(text)); button.setAttribute('aria-label', label); button.title = title;
      button.onmousedown = event => event.preventDefault(); button.onclick = handler;
      group.append(button); return button;
    };
    const focusCell = (row: number, column: number) => table.rows[row]?.cells[column]?.focus();
    const insertRow = (index: number, column: number) => {
      rows.splice(index, 0, rows[0].map(() => ''));
      commit(true); focusCell(index, column);
    };
    const insertion = group();
    action(insertion, '+ 行', '在当前行后插入一行', () => insertRow(currentRow + 1, currentCol), 'add', '行');
    action(insertion, '+ 列', '在当前列后插入一列', () => {
      const row = currentRow, column = currentCol + 1;
      for (const values of rows) values.splice(column, 0, '');
      align.splice(column, 0, null);
      commit(true); focusCell(row, column);
    }, 'add', '列');
    const removal = group();
    const removeRow = action(removal, '− 行', '删除当前行', () => {
      rows.splice(currentRow, 1); commit(true);
    }, 'remove', '行');
    const removeColumn = action(removal, '− 列', '删除当前列', () => {
      for (const row of rows) row.splice(currentCol, 1);
      align.splice(currentCol, 1); commit(true);
    }, 'remove', '列');
    const alignment = group();
    const alignButtons = ([['左', '左对齐', 'left'], ['中', '居中对齐', 'center'], ['右', '右对齐', 'right']] as const).map(([text, label, value]) => ({
      value, button: action(alignment, label, `当前列${label}`, () => {
        const cell = document.activeElement as HTMLElement;
        const before = root.contains(cell) && cell.matches('th[contenteditable=true],td[contenteditable=true]') ? cursor(cell) : undefined;
        align[currentCol] = value; commit(true, before ? { before, after: { ...before } } : undefined);
      }, undefined, text),
    }));
    const headerButton = action(group(), '取消表头', '将首行改为普通数据行，保留文字', () => {
      const cell = document.activeElement as HTMLElement;
      const before = root.contains(cell) && cell.matches('th[contenteditable=true],td[contenteditable=true]') ? cursor(cell) : undefined;
      header = !header; commit(true, before ? { before, after: { ...before } } : undefined);
    });
    const updateToolbar = () => {
      removeRow.disabled = (header && currentRow === 0) || rows.length <= (header ? 2 : 1);
      removeColumn.disabled = rows[0].length <= 1;
      headerButton.textContent = header ? '取消表头' : '恢复表头'; headerButton.setAttribute('aria-label', headerButton.textContent);
      headerButton.title = header ? '将首行改为普通数据行，保留文字' : '将首行恢复为表头，保留文字';
      for (const { value, button } of alignButtons) button.setAttribute('aria-pressed', String(value === (align[currentCol] ?? 'left')));
    };
    const draw = () => {
      table.replaceChildren(); rows.forEach((row, index) => { const tr = document.createElement('tr'); row.forEach((value, col) => {
        const cell = document.createElement(index === 0 && header ? 'th' : 'td'); cell.tabIndex = 0; cell.style.textAlign = align[col] ?? ''; cell.dataset.row = String(index); cell.dataset.col = String(col); cell.dataset.value = value;
        const ast = parseMarkdown(value); appendChildren(cell, ast.children?.[0]?.children ?? [], this.context.host);
        cell.onfocus = () => { currentRow = index; currentCol = col; updateToolbar(); cell.contentEditable = 'true'; cell.textContent = rows[index][col]; const range = document.createRange(); range.selectNodeContents(cell); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); };
        cell.onblur = () => { const value = cell.textContent ?? ''; cell.contentEditable = 'false'; if (value !== rows[index][col]) { rows[index][col] = value; commit(); } cell.replaceChildren(); appendChildren(cell, parseMarkdown(value).children?.[0]?.children ?? [], this.context.host); };
        cell.onbeforeinput = event => { event.stopPropagation(); beforeInput = cursor(cell); }; cell.onpaste = event => event.stopPropagation();
        cell.oninput = event => {
          event.stopPropagation(); const after = cursor(cell), before = beforeInput ?? { ...after, value: rows[index][col] };
          beforeInput = undefined; rows[index][col] = after.value; commit(!event.isTrusted, { before, after });
        };
        cell.onkeydown = event => {
          event.stopPropagation();
          if (event.isComposing || event.keyCode === 229) return;
          if (['ArrowUp', 'ArrowDown'].includes(event.key) && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
            const selection = window.getSelection(), forward = event.key === 'ArrowDown';
            if (selection?.isCollapsed && cell.contains(selection.anchorNode)) {
              const { edge, x } = tableCellEdge(cell, forward);
              if (edge) {
                event.preventDefault(); const next = table.rows[index + (forward ? 1 : -1)]?.cells[col];
                if (next) focusTableCell(next, forward, x);
                else leaveBlock(root, outer, forward, x);
              }
            }
          }
          if (event.key === 'Tab') { event.preventDefault(); const cells = [...table.querySelectorAll<HTMLElement>('th,td')]; const next = cells[cells.indexOf(cell) + (event.shiftKey ? -1 : 1)]; if (next) next.focus(); else if (!event.shiftKey) { cell.blur(); insertRow(rows.length, 0); } }
          if (event.key === 'Enter') { event.preventDefault(); cell.blur(); enterAfter(outer, ((root as any).context as Context).to); }
          if (event.key === 'Escape') { event.preventDefault(); cell.textContent = rows[index][col]; cell.blur(); outer.focus(); }
        }; tr.append(cell);
      }); table.append(tr); });
    }; draw(); updateToolbar(); const content = document.createElement('div'); content.className = 'table-content'; content.append(table); root.append(toolbar, content);
    (root as any).syncTable = (ctx: Context) => {
      const focused = root.contains(document.activeElement) && document.activeElement?.matches('th[contenteditable=true],td[contenteditable=true]') ? document.activeElement as HTMLElement : null;
      const oldText = focused?.textContent ?? ''; const native = window.getSelection(); let anchor = 0, head = 0;
      const offset = (node: Node | null, at: number) => { if (!node || !focused?.contains(node)) return 0; const range = document.createRange(); range.selectNodeContents(focused); range.setEnd(node, at); return range.toString().length; };
      if (focused && native) { anchor = offset(native.anchorNode, native.anchorOffset); head = offset(native.focusNode, native.focusOffset); }
      const r = Number(focused?.dataset.row ?? 0), c = Number(focused?.dataset.col ?? 0);
      rows = tableRows(ctx.source); align = ctx.node.align ?? []; header = ctx.node.header !== false;
      const saved = outer.state.field(tableCursor);
      const value = saved?.value.replace(/(?<!\\)\|/g, '\\|').replace(/\n/g, ' ').trim();
      const remembered = saved?.from === ctx.from && rows[saved.row]?.[saved.column] === value ? saved : null;
      if (remembered) rows[remembered.row][remembered.column] = remembered.value;
      const restoring = !!remembered && remembered !== appliedCursor;
      currentRow = Math.min(currentRow, rows.length - 1); currentCol = Math.min(currentCol, rows[0].length - 1);
      updateToolbar();
      const structural = table.rows.length !== rows.length || table.rows[0]?.cells[0]?.tagName !== (header ? 'TH' : 'TD') || [...table.rows].some((row, index) => row.cells.length !== rows[index]?.length);
      if (!focused || structural) { if (focused) focused.onblur = null; draw(); }
      const field = restoring ? table.rows[remembered!.row]?.cells[remembered!.column] : focused ? table.rows[Math.min(r, rows.length - 1)]?.cells[Math.min(c, rows[0].length - 1)] : null;
      for (const row of [...table.rows]) for (const cell of [...row.cells]) {
        const next = rows[Number(cell.dataset.row)]?.[Number(cell.dataset.col)] ?? ''; cell.style.textAlign = align[Number(cell.dataset.col)] ?? '';
        if (cell !== field && cell.dataset.value !== next) { cell.replaceChildren(); appendChildren(cell, parseMarkdown(next).children?.[0]?.children ?? [], this.context.host); }
        cell.dataset.value = next;
      }
      if (field && (restoring || structural || field.textContent !== rows[Number(field.dataset.row)][Number(field.dataset.col)])) {
        const value = rows[Number(field.dataset.row)][Number(field.dataset.col)];
        if (document.activeElement !== field) field.focus();
        if (field.textContent !== value) field.textContent = value;
        if (!field.firstChild) field.append(document.createTextNode(''));
        const changes = ChangeSet.of(textEdits(oldText, value), oldText.length); const mappedAnchor = changes.mapPos(anchor, 1), mappedHead = changes.mapPos(head, anchor === head ? 1 : -1);
        const nextAnchor = restoring ? remembered!.anchor : mappedAnchor, nextHead = restoring ? remembered!.head : mappedHead;
        const current = nativeSelection(field);
        if (current.anchor !== nextAnchor || current.head !== nextHead) restoreNativeSelection(field, nextAnchor, nextHead);
      }
      appliedCursor = saved;
    };
  }
  updateDOM(frame: HTMLElement) {
    const root = frame.firstElementChild as HTMLElement;
    if (!['code', 'table', 'math'].includes(this.kind) || !root.classList.contains(`md-${this.kind}`)) return false;
    const previousLayout = (frame as any).blockLayout as BlockLayout;
    if (this.layout.height < 0 && previousLayout?.height > 0) this.layout.height = previousLayout.height;
    (frame as any).blockLayout = this.layout;
    (root as any).context = this.context; root.dataset.from = String(this.context.from); root.dataset.to = String(this.context.to);
    if (this.kind === 'code') { (root as any).syncCode(this.context.node.value ?? ''); (root as any).syncDiagram?.(this.context.node.value ?? ''); (root as any).syncLanguage?.(this.context.node.lang ?? ''); const input = root.querySelector('input')!; if (document.activeElement !== input) input.value = this.context.node.lang ?? ''; if (root.classList.contains('md-diagram') !== (this.context.node.lang === 'mermaid')) return false; }
    if (this.kind === 'table') (root as any).syncTable(this.context);
    if (this.kind === 'math' && !root.contains(document.activeElement)) { root.querySelector('textarea')!.value = this.context.node.value ?? ''; root.querySelector('.math-result')!.innerHTML = katex.renderToString(this.context.node.value ?? '', { displayMode: true, throwOnError: false, strict: 'ignore', trust: false }); }
    return true;
  }
  destroy(frame: HTMLElement) { (frame as any).disposeMeasure?.(); const root = frame.firstElementChild as HTMLElement; (root as any).diagramDispose?.(); (root as any).disposeGithub?.(); widgetEditors.get(root)?.destroy(); }
  ignoreEvent() { return true; }
}
function previewDecorations(state: EditorState, ast: MarkdownNode, host: Host, layouts?: ReadonlyMap<string, BlockLayout>): DecorationSet {
  if (state.field(sourceField)) return Decoration.none;
  const source = state.doc.toString(); const ranges: ReturnType<Decoration['range']>[] = [];
  const footnotes = new Map<string, string>();
  const orderedMarkers = new WeakMap<MarkdownNode, { number: number; width: string }>();
  walk(ast, node => {
    if (node.type === 'footnoteDefinition') footnotes.set(node.identifier!, plainText(node));
    if (node.type === 'list' && node.ordered) { const start = node.start ?? 1; const width = `${Math.max(String(start).length, String(start + (node.children?.length ?? 1) - 1).length) + 1}ch`; node.children?.forEach((item, index) => orderedMarkers.set(item, { number: start + index, width })); }
  });
  const selection = state.selection.main;
  const active = (from: number, to: number) => selection.empty ? selection.head >= from && selection.head <= to : selection.from < to && selection.to > from;
  const hide = (from: number, to: number) => { if (to > from) ranges.push(Decoration.replace({}).range(from, to)); };
  const mark = (from: number, to: number, cls: string, attributes?: Record<string, string>) => { if (to > from) ranges.push(Decoration.mark({ class: cls, attributes }).range(from, to)); };
  const line = (from: number, cls: string, attributes?: Record<string, string>) => ranges.push(Decoration.line({ class: cls, attributes }).range(state.doc.lineAt(from).from));
  const block = (node: MarkdownNode, kind: string, always = false) => {
    const from = startOf(node), to = endOf(node); if (!always && active(from, to)) return false;
    const signature = kind === 'toc' ? JSON.stringify(headings(ast)) : kind === 'image' ? node.url : undefined;
    ranges.push(Decoration.replace({ block: true, widget: new BlockWidget({ node, from, to, source: source.slice(from, to), host, signature }, kind, layouts?.get(`${from}:${to}:${kind}`)) }).range(from, to)); return true;
  };
  const visit = (node: MarkdownNode, parent?: MarkdownNode) => {
    const from = startOf(node), to = endOf(node); const raw = source.slice(from, to);
    const topLevel = !parent || parent.type === 'root';
    if (topLevel && editableCode(node, raw)) { block(node, 'code', true); return; }
    if (node.type === 'code' && !topLevel) for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) line(state.doc.line(n).from, 'md-nested-code');
    if (node.type === 'table' && topLevel) { block(node, 'table', true); return; }
    if (node.type === 'math' && topLevel) { block(node, 'math', true); return; }
    if (node.type === 'thematicBreak') { if (block(node, 'rule')) return; }
    if (node.type === 'html' && raw.includes('\n') && block(node, 'html')) return;
    if (node.type === 'paragraph' && /^\[toc\]$/i.test(raw.trim()) && block(node, 'toc')) return;
    if (node.type === 'image' && parent?.type === 'paragraph' && parent.children?.length === 1) { block(node, 'image', true); return; }
    if (node.type === 'heading') {
      const presentation = sectionHeadingPresentation(node);
      if (presentation) mark(presentation.title.from, presentation.title.to, 'md-section-ink');
      for (const subtitle of presentation?.subtitles ?? []) ranges.push(Decoration.mark({ tagName: 'small', class: 'md-section-subtitle' }).range(subtitle.from, subtitle.to));
      for (const marker of presentation?.markers ?? []) if (!active(marker.from, marker.to)) hide(marker.from, marker.to);
      const row = state.doc.lineAt(from);
      const prefix = /^#{1,6}(?:[ \t]+|$)/.exec(raw);
      const cls = `md-heading md-h${node.depth}`;
      if (prefix) {
        line(from, cls);
        const showMarkers = parent?.type === 'listItem' && state.doc.lineAt(startOf(parent)).number === row.number && active(row.from, row.to);
        const headingMarker = (start: number, end: number) => showMarkers ? mark(start, end, 'md-heading-marker') : hide(start, end);
        headingMarker(from, from + prefix[0].length);
        const suffix = /[ \t]+#+[ \t]*$/.exec(raw);
        if (suffix && suffix.index >= prefix[0].length) headingMarker(to - suffix[0].length, to);
      } else {
        const underline = state.doc.lineAt(to);
        const editingUnderline = active(underline.from, underline.to);
        // A lone dash can still become a list item while the user edits this line.
        if (!(editingUnderline && /(?:^|[> \t])-[ \t]*$/.test(underline.text))) {
          const last = underline.number - 1;
          for (let number = row.number; number <= last; number++) {
            const continuation = number > row.number ? ' md-heading-continuation' : '';
            const continued = number < last ? ' md-heading-continued' : '';
            line(state.doc.line(number).from, cls + continuation + continued);
          }
          if (!editingUnderline) hide(state.doc.line(last).to, to);
        }
      }
    }
    if (node.type === 'blockquote') {
      for (let number = state.doc.lineAt(from).number; number <= state.doc.lineAt(to).number; number++) { const row = state.doc.line(number); line(row.from, 'md-quote'); const marker = /^(\s*>\s?)+/.exec(row.text); if (marker) { if (active(row.from, row.to)) mark(row.from, row.from + marker[0].length, 'md-quote-marker'); else hide(row.from, row.from + marker[0].length); } }
    }
    if (node.type === 'listItem') {
      const row = state.doc.lineAt(from); const ordered = orderedMarkers.get(node);
      line(from, (node.checked !== null && node.checked !== undefined ? 'md-task' : 'md-list') + (ordered && from === row.from ? ' md-ordered-hanging' : ''), ordered ? { style: `--list-marker-width:${ordered.width}` } : undefined);
      const prefix = /^([ \t]*)([-+*]|\d+[.)])(?:[ \t]+|$)/.exec(row.text.slice(from - row.from));
      if (prefix && ordered) {
        const markerFrom = from + prefix[1].length;
        const label = `${ordered.number}${prefix[2].slice(-1)}`;
        // A noneditable marker keeps Chromium's native composition out of the
        // source prefix, including clicks between the number and the first word.
        ranges.push(Decoration.replace({ widget: new InlineWidget('list-number', label, host) }).range(markerFrom, from + prefix[0].length));
      }
      if (prefix && !active(row.from, row.to)) {
        if (node.checked !== null && node.checked !== undefined) {
          const task = raw.indexOf('[', prefix[0].length); if (task >= 0) { hide(from + (ordered ? prefix[0].length : prefix[1].length), from + task); ranges.push(Decoration.replace({ widget: new TaskWidget(node.checked, from + task) }).range(from + task, from + task + 3)); }
        } else if (!parent?.ordered) ranges.push(Decoration.replace({ widget: new InlineWidget('bullet', '•', host) }).range(from + prefix[1].length, from + prefix[0].length));
      }
      if (node.checked) mark(from, to, 'md-completed');
    }
    if (['strong', 'emphasis', 'delete', 'inlineCode', 'link', 'linkReference'].includes(node.type)) {
      const cls: Record<string, string> = { strong: 'md-strong', emphasis: 'md-em', delete: 'md-del', inlineCode: 'md-inline-code', link: 'md-link', linkReference: 'md-link' };
      const innerFrom = node.children?.length ? startOf(node.children[0]) : from + (/^`+/.exec(raw)?.[0].length ?? 1);
      const innerTo = node.children?.length ? endOf(node.children[node.children.length - 1]) : to - (/`+$/.exec(raw)?.[0].length ?? 1);
      const url = node.url; mark(innerFrom, innerTo, cls[node.type], url ? { 'data-href': url } : undefined);
      if (!active(from, to)) { hide(from, innerFrom); hide(innerTo, to); }
    }
    if (node.type === 'inlineMath' && !active(from, to)) { ranges.push(Decoration.replace({ widget: new InlineWidget('math', node.value ?? '', host) }).range(from, to)); return; }
    if (node.type === 'inlineArrow' && !active(from, to)) { ranges.push(Decoration.replace({ widget: new InlineWidget('arrow', JSON.stringify(node.arrow), host) }).range(from, to)); return; }
    if (node.type === 'image' && !active(from, to)) { ranges.push(Decoration.replace({ widget: new InlineWidget('image', JSON.stringify([node.url, node.alt]), host) }).range(from, to)); return; }
    if (node.type === 'footnoteReference' && !active(from, to)) { ranges.push(Decoration.replace({ widget: new InlineWidget('footnote', JSON.stringify([node.identifier, footnotes.get(node.identifier!) ?? '']), host) }).range(from, to)); return; }
    if (node.type === 'footnoteDefinition') { line(from, 'md-footnote-definition'); const prefix = /^\[\^[^\]]+\]:\s*/.exec(raw); if (prefix && !active(from, to)) hide(from, from + prefix[0].length); }
    if (node.type === 'html' && !raw.includes('\n') && !active(from, to)) { if (/^<\/?(?:u|sub|sup|mark)>$/i.test(raw)) hide(from, to); }
    if (node.type === 'text') {
      for (const match of raw.matchAll(/:([a-z_0-9+-]+):/g)) if (emoji[match[1]]) { const offset = from + match.index!; if (!active(offset, offset + match[0].length)) ranges.push(Decoration.replace({ widget: new InlineWidget('emoji', emoji[match[1]], host) }).range(offset, offset + match[0].length)); }
      for (const match of raw.matchAll(/(==)([^=\n]+)\1|(\^)([^\^\n]+)\3|(?<!~)(~)([^~\n]+)\5(?!~)/g)) {
        const offset = from + match.index!; const delimiter = match[1] ?? match[3] ?? match[5]; const length = delimiter.length;
        mark(offset + length, offset + match[0].length - length, match[1] ? 'md-highlight' : match[3] ? 'md-sup' : 'md-sub');
        if (!active(offset, offset + match[0].length)) { hide(offset, offset + length); hide(offset + match[0].length - length, offset + match[0].length); }
      }
    }
    if (node.type === 'paragraph' || node.type === 'heading') for (const match of raw.matchAll(/<(u|sub|sup|mark)>([\s\S]*?)<\/\1>/g)) {
      const offset = from + match.index!; const opening = match[1].length + 2; const closing = opening + 1;
      mark(offset + opening, offset + match[0].length - closing, { u: 'md-underline', sub: 'md-sub', sup: 'md-sup', mark: 'md-highlight' }[match[1]]!);
    }
    for (const child of node.children ?? []) visit(child, node);
  };
  visit(ast);
  // YAML front matter stays readable, but receives a compact metadata block style.
  const yaml = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(source);
  if (yaml) { const to = yaml[0].trimEnd().length; for (let n = 1; n <= state.doc.lineAt(to).number; n++) line(state.doc.line(n).from, 'md-frontmatter'); }
  return Decoration.set(ranges, true);
}
function sectionTitleDecorations(state: EditorState, ast: MarkdownNode): DecorationSet {
  if (state.field(sourceField)) return Decoration.none;
  const ranges: ReturnType<Decoration['range']>[] = [];
  walk(ast, node => {
    const presentation = sectionHeadingPresentation(node);
    if (presentation && presentation.title.from < presentation.title.to) ranges.push(Decoration.mark({ class: 'md-section-title' }).range(presentation.title.from, presentation.title.to));
  });
  return Decoration.set(ranges, true);
}
function highlightSelection(view: EditorView): boolean {
  const { from, to } = view.state.selection.main; if (from === to) return false;
  let code = false;
  walk(parseMarkdown(view.state.doc.toString()), node => { if (node.type === 'code' && startOf(node) < to && endOf(node) > from) code = true; });
  if (code) return false; wrapSelection(view, '=='); return true;
}
export function wrapSelection(view: EditorView, left: string, right = left) {
  const selection = view.state.selection.main; const result = toggleMarkup(view.state.doc.toString(), selection.from, selection.to, left, right);
  const reverse = selection.anchor > selection.head;
  if (result.changes.length) view.dispatch({ changes: result.changes, selection: { anchor: reverse ? result.head : result.anchor, head: reverse ? result.anchor : result.head }, annotations: isolateHistory.of('full'), scrollIntoView: true }); view.focus();
}
function indentProse(view: EditorView, ast: MarkdownNode, outdent: boolean) {
  const { state } = view;
  if (state.field(sourceField) || state.readOnly || view.compositionStarted || state.field(compositionField)) return false;
  const numbers = new Set<number>();
  for (const range of state.selection.ranges) {
    const last = !range.empty && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
    for (let number = state.doc.lineAt(range.from).number; number <= state.doc.lineAt(last).number; number++) numbers.add(number);
  }
  const blocks = (ast.children ?? []).map(node => ({ node, first: state.doc.lineAt(startOf(node)).number, last: state.doc.lineAt(endOf(node)).number }));
  const rows = [...numbers].sort((a, b) => a - b).map(number => state.doc.line(number));
  let prose = false;
  for (const row of rows) {
    const block = blocks.find(block => block.first <= row.number && block.last >= row.number)?.node;
    if (!block && !row.text.trim()) { if (rows.length === 1) prose = true; continue; }
    if (!block || block.type !== 'paragraph' || /^\[toc\]$/i.test(state.sliceDoc(startOf(block), endOf(block)).trim()) || (block.children?.length === 1 && block.children[0].type === 'image')) return false;
    prose = true;
  }
  if (!prose || (outdent && !rows.some(row => row.text.startsWith('\u00a0')))) return false;
  const size = getIndentUnit(state);
  const changes: Array<{ from: number; to?: number; insert?: string }> = [];
  for (const row of rows) {
    if (outdent) {
      const prefix = /^[ \u00a0]+/.exec(row.text)?.[0] ?? '';
      if (prefix) changes.push({ from: row.from, to: row.from + Math.min(size, prefix.length) });
    } else if (row.text.trim() || rows.length === 1) {
      // NBSP keeps the existing space width and survives Markdown/HTML export
      // without turning ordinary prose into a four-space code block.
      changes.push({ from: row.from, insert: '\u00a0'.repeat(size) });
    }
  }
  const mapping = state.changes(changes);
  view.dispatch({ changes: mapping, selection: state.selection.map(mapping, 1), userEvent: outdent ? 'delete.dedent' : 'input.indent' });
  return true;
}
export function setBlock(view: EditorView, prefix: string) {
  const selection = view.state.selection.main; const changes: Array<{ from: number; to: number; insert: string }> = [];
  const start = view.state.doc.lineAt(selection.from).number; const end = view.state.doc.lineAt(!selection.empty && view.state.doc.lineAt(selection.to).from === selection.to ? selection.to - 1 : selection.to).number;
  for (let n = start; n <= end; n++) { const row = view.state.doc.line(n); const previous = /^(#{1,6}\s+|>[ \t]?|[-+*]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/.exec(row.text)?.[0] ?? ''; changes.push({ from: row.from, to: row.from + previous.length, insert: previous === prefix || (prefix === '> ' && previous.startsWith('>')) ? '' : prefix }); }
  const mapping = view.state.changes(changes);
  view.dispatch({ changes: mapping, selection: view.state.selection.map(mapping, 1), annotations: isolateHistory.of('full'), scrollIntoView: true }); view.focus();
}
function setHeading(view: EditorView, level: number | 'increase' | 'decrease') {
  const { doc, selection } = view.state, range = selection.main;
  const start = doc.lineAt(range.from).number;
  const end = doc.lineAt(!range.empty && doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to).number;
  const source = doc.toString(), starts = new Map<number, number>();
  walk(parseMarkdown(source), (node, parent) => {
    const first = doc.lineAt(startOf(node)).number, last = doc.lineAt(endOf(node)).number;
    if (last < start || first > end) return;
    if (node.type === 'listItem' || node.type === 'blockquote') {
      const row = doc.line(first);
      const marker = (node.type === 'listItem' ? /^[ \t]*(?:[-+*]|\d+[.)])(?:[ \t]+|$)/ : /^>[ \t]?/).exec(source.slice(startOf(node), row.to));
      if (marker) starts.set(first, startOf(node) + marker[0].length);
    }
    if (node.type !== 'paragraph' && node.type !== 'heading') return;
    for (let number = Math.max(first, start); number <= Math.min(last, end); number++) {
      const row = doc.line(number);
      let from = number === first ? startOf(node) : row.from + /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(row.text)![0].length;
      // A task marker cannot wrap a heading in GFM. Keep its text so converting
      // back to a paragraph restores the checkbox and its checked state.
      if (number === first && parent?.type === 'listItem' && parent.checked != null) {
        from -= /\[[ xX]\][ \t]+$/.exec(source.slice(row.from, from))?.[0].length ?? 0;
      }
      starts.set(number, from);
    }
  });
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (let number = start; number <= end; number++) {
    const row = doc.line(number), from = starts.get(number) ?? row.from;
    const previous = /^(#{1,6})(?:[ \t]+|$)/.exec(source.slice(from, row.to));
    const depth = previous?.[1].length ?? 0;
    const next = typeof level === 'number' ? (level === depth ? 0 : level) : Math.max(0, Math.min(6, depth + (level === 'increase' ? 1 : -1)));
    let insert = next ? '#'.repeat(next) + ' ' : '';
    if (insert && from > row.from && /\S/.test(source[from - 1])) insert = ' ' + insert;
    if (insert !== (previous?.[0] ?? '')) changes.push({ from, to: from + (previous?.[0].length ?? 0), insert });
  }
  const mapping = view.state.changes(changes);
  if (changes.length) view.dispatch({ changes: mapping, selection: selection.map(mapping, 1), annotations: isolateHistory.of('full'), scrollIntoView: true });
  view.focus();
}
function insertBlock(view: EditorView, content: string, cursorOffset: number) {
  let { from, to } = view.state.selection.main;
  if (from === to) { const widget = [...view.dom.querySelectorAll<HTMLElement>('.md-block')].find(root => Number(root.dataset.from) < from && Number(root.dataset.to) > from); if (widget) from = to = Number(widget.dataset.to); }
  const prefix = view.state.sliceDoc(0, from), suffix = view.state.sliceDoc(to);
  const before = from > 0 ? '\n'.repeat(Math.max(0, 2 - (/\n{1,2}$/.exec(prefix)?.[0].length ?? 0))) : '';
  const after = '\n'.repeat(Math.max(0, 2 - (/^\n{1,2}/.exec(suffix)?.[0].length ?? 0)));
  view.dispatch({ changes: { from, to, insert: before + content + after }, selection: { anchor: from + before.length + cursorOffset }, annotations: isolateHistory.of('full'), scrollIntoView: true }); view.focus();
  focusEmbedded(view, from + before.length + cursorOffset);
}
export function editorAction(view: EditorView, action: string): boolean {
  if (action === 'undo') return undo(view); if (action === 'redo') return redo(view);
  if (action === 'find' || action === 'replace') return openSearchPanel(view);
  if (action === 'tidy-chinese') { const selected = view.state.selection.main; const changes = tidyChineseMarkdown(view.state.doc.toString(), selected.empty ? undefined : { from: selected.from, to: selected.to }); if (changes.length) view.dispatch({ changes, annotations: isolateHistory.of('full') }); return true; }
  if (/^heading-[0-6]$/.test(action)) { setHeading(view, Number(action.slice(-1))); return true; }
  if (action === 'heading-increase' || action === 'heading-decrease') { setHeading(view, action === 'heading-increase' ? 'increase' : 'decrease'); return true; }
  const formats: Record<string, [string, string?]> = { bold: ['**'], italic: ['*'], underline: ['<u>', '</u>'], strike: ['~~'], 'inline-code': ['`'], highlight: ['=='], subscript: ['~'], superscript: ['^'] };
  if (formats[action]) { wrapSelection(view, ...formats[action]); return true; }
  const blocks: Record<string, string> = { quote: '> ', bullet: '- ', ordered: '1. ', task: '- [ ] ' };
  if (blocks[action]) { setBlock(view, blocks[action]); return true; }
  if (action === 'link') { wrapSelection(view, '[', '](https://)'); return true; }
  if (action === 'image') { wrapSelection(view, '![', '](图片路径)'); return true; }
  if (action === 'code') { const selected = view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to); insertBlock(view, '```\n' + selected + '\n```', 4); return true; }
  if (action === 'math') { insertBlock(view, '$$\n\n$$', 3); return true; }
  if (action === 'table') { insertBlock(view, '| 标题 | 标题 |\n| --- | --- |\n|  |  |', 2); return true; }
  if (action === 'toc') { insertBlock(view, '[toc]', 5); return true; }
  if (action === 'rule') { insertBlock(view, '---', 3); return true; }
  if (action === 'clear-format') {
    const selection = view.state.selection.main, result = clearMarkup(view.state.doc.toString(), selection.from, selection.to), reverse = selection.anchor > selection.head;
    if (result.changes.length) view.dispatch({ changes: result.changes, selection: { anchor: reverse ? result.head : result.anchor, head: reverse ? result.anchor : result.head }, annotations: isolateHistory.of('full'), scrollIntoView: true });
    return true;
  }
  return false;
}
function deleteParagraphBoundary(view: EditorView, backward: boolean): boolean {
  if (view.state.field(sourceField) || view.composing || view.compositionStarted || view.state.selection.ranges.length !== 1) return false;
  const selection = view.state.selection.main;
  if (!selection.empty) return false;
  const row = view.state.doc.lineAt(selection.head);
  if (selection.head !== (backward ? row.from : row.to)) return false;
  const from = backward ? selection.head - 2 : selection.head, to = from + 2;
  const source = view.state.doc.toString();
  if (from < 0 || to > source.length || source.slice(from, to) !== '\n\n') return false;
  if (view.state.field(paragraphBreaks).some(range => range.from === from && range.to === to)) {
    view.dispatch({ changes: { from, to }, selection: { anchor: from }, annotations: isolateHistory.of('full'), scrollIntoView: true });
    return true;
  }
  // A paragraph separator is one editing action. Leave additional blank lines,
  // explicit line breaks, nested lists and block widgets to their own keymaps.
  if (source[from - 1] === '\n' || source[to] === '\n') return false;
  const nodes = parseMarkdown(source).children ?? [];
  const editable = (node?: MarkdownNode) => node?.type === 'heading' || (node?.type === 'paragraph' &&
    !/^\[toc\]$/i.test(source.slice(startOf(node), endOf(node)).trim()) &&
    !(node.children?.length === 1 && node.children[0].type === 'image'));
  if (!editable(nodes.find(node => endOf(node) === from)) || (to !== source.length && !editable(nodes.find(node => startOf(node) === to)))) return false;
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, annotations: isolateHistory.of('full'), scrollIntoView: true });
  return true;
}
function orderedBodyAt(view: EditorView, line: Element | null) {
  const markers = line?.querySelectorAll('.md-list-number');
  if (!markers?.length) return undefined;
  const from = view.posAtDOM(markers[0]), last = view.posAtDOM(markers[markers.length - 1]);
  const row = view.state.doc.lineAt(last);
  const prefix = /^\d+[.)][ \t]*/.exec(row.text.slice(last - row.from));
  return prefix && { from, row, position: last + prefix[0].length };
}
const orderedMouseSelection = EditorView.mouseSelectionStyle.of((view, event) => {
  if (!(event.target instanceof Element) || event.button !== 0 || event.detail > 1 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return null;
  const body = orderedBodyAt(view, event.target.closest('.cm-line'));
  if (!body || view.posAtCoords({ x: event.clientX, y: event.clientY }, false) >= body.position) return null;
  let { from, position } = body;
  return {
    get(current) {
      const head = view.posAtCoords({ x: current.clientX, y: current.clientY }, false);
      // A click in the marker gutter puts the caret in prose. Once the
      // pointer reaches prose, select from the original Markdown marker.
      if (head >= from && head <= position) return EditorSelection.single(position);
      return EditorSelection.single(head < from ? position : from, head);
    },
    update(update) {
      if (!update.docChanged) return;
      from = update.changes.mapPos(from);
      position = update.changes.mapPos(position);
    },
  };
});
function moveToOrderedBoundary(view: EditorView, key: 'Home' | 'ArrowLeft') {
  const { main, ranges } = view.state.selection;
  if (!main.empty || ranges.length !== 1 || view.compositionStarted) return false;
  const { node } = view.domAtPos(main.head);
  const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line') ?? null;
  const body = orderedBodyAt(view, line);
  if (!body) return false;
  const { position, row } = body;
  let target = position;
  if (key === 'Home') {
    if (view.moveToLineBoundary(main, false).head > position) return false;
  } else {
    if (main.head > position) return false;
    if (main.head === position && row.number > 1) target = view.state.doc.line(row.number - 1).to;
  }
  view.dispatch({ selection: { anchor: target }, scrollIntoView: true });
  return true;
}
function listContinuation(view: EditorView, ast: MarkdownNode) {
  const selection = view.state.selection.main;
  let item: MarkdownNode | undefined, proseParent: MarkdownNode | undefined;
  walk(ast, (node, parent) => {
    if (startOf(node) > selection.from || endOf(node) < selection.to) return;
    if (node.type === 'listItem') item = node;
    if (node.type === 'paragraph' || node.type === 'heading') proseParent = parent;
  });
  if (!item || proseParent !== item) return;
  const row = view.state.doc.lineAt(startOf(item)), before = row.text.slice(0, startOf(item) - row.from);
  const marker = /^([ \t]*)([-+*]|(\d+)([.)]))([ \t]+)(?:\[[ xX]\][ \t]+)?/.exec(row.text.slice(startOf(item) - row.from));
  if (!marker) return;
  const outer = before.replace(/[^\t >]/g, ' ');
  const next = marker[3] ? `${Number(marker[3]) + 1}${marker[4]}` : marker[2];
  return { first: row.number, indent: (before + marker[0]).replace(/[^\t >]/g, ' '), next: outer + marker[1] + next + marker[5] + (item.checked != null ? '[ ] ' : '') };
}
function softEnter(view: EditorView, ast: MarkdownNode) {
  const { from, to } = view.state.selection.main;
  const source = view.state.field(sourceField);
  const insert = source ? '\n' : '  \n' + (listContinuation(view, ast)?.indent ?? '');
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length } });
  return true;
}
function smartEnter(view: EditorView, ast: MarkdownNode): boolean {
  if (view.state.field(sourceField)) return false;
  const selection = view.state.selection.main;
  const row = view.state.doc.lineAt(selection.head);
  const heading = /^#{1,6}[ \t]+/.exec(row.text);
  if (selection.empty && heading) {
    if (!row.text.slice(heading[0].length).trim()) { view.dispatch({ changes: { from: row.from, to: row.to }, selection: { anchor: row.from }, annotations: isolateHistory.of('full') }); return true; }
    if (selection.head <= row.from + heading[0].length) { view.dispatch({ changes: { from: row.from, insert: '\n' }, selection: { anchor: row.from + 1 + heading[0].length }, annotations: isolateHistory.of('full'), scrollIntoView: true }); return true; }
  }
  if (selection.empty && selection.head === row.to && row.text.trim()) {
    const list = listContinuation(view, view.state.field(compositionField) ? parseMarkdown(view.state.doc.toString()) : ast);
    if (list && row.number > list.first) {
      const insert = '\n' + list.next;
      view.dispatch({ changes: { from: selection.head, insert }, selection: { anchor: selection.head + insert.length }, annotations: isolateHistory.of('full'), scrollIntoView: true });
      return true;
    }
  }
  if (!selection.empty || selection.head !== row.to) {
    if (selection.empty && insertNewlineContinueMarkup(view)) return true;
    view.dispatch({ changes: { from: selection.from, to: selection.to, insert: '\n\n' }, effects: paragraphBreakEffect.of({ from: selection.from, to: selection.from + 2 }), selection: { anchor: selection.from + 2 }, annotations: isolateHistory.of('full'), scrollIntoView: true }); return true;
  }
  if (row.number === 1 && row.text === '---') { view.dispatch({ changes: { from: row.to, insert: '\n\n---\n\n' }, selection: { anchor: row.to + 1 } }); return true; }
  if (/^\s*(`{3,}|~{3,})\w*$/.test(row.text)) { const fence = /^\s*(`{3,}|~{3,})/.exec(row.text)![1]; view.dispatch({ changes: { from: row.to, insert: `\n\n${fence}\n` }, selection: { anchor: row.to + 1 } }); focusEmbedded(view, row.to + 1); return true; }
  if (row.text === '$$') { view.dispatch({ changes: { from: row.to, insert: '\n\n$$\n' }, selection: { anchor: row.to + 1 } }); focusEmbedded(view, row.to + 1); return true; }
  if (/^\s*\|.*\|\s*$/.test(row.text) && row.text.split('|').length > 2 && (row.number === 1 || !view.state.doc.line(row.number - 1).text.trim().startsWith('|'))) {
    const cells = tableRows(row.text)[0]; const separator = '\n| ' + cells.map(() => '---').join(' | ') + ' |\n| ' + cells.map(() => '').join(' | ') + ' |\n';
    view.dispatch({ changes: { from: row.to, insert: separator }, selection: { anchor: row.to + 1 } }); focusEmbedded(view, row.to + 1); return true;
  }
  if (insertNewlineContinueMarkup(view)) return true;
  view.dispatch({ changes: { from: selection.from, to: selection.to, insert: row.text.trim() ? '\n\n' : '\n' }, effects: row.text.trim() ? paragraphBreakEffect.of({ from: selection.from, to: selection.from + 2 }) : [], selection: { anchor: selection.from + (row.text.trim() ? 2 : 1) }, scrollIntoView: true }); return true;
}
export class MarkdownEditor {
  readonly view: EditorView;
  private readonly preview: StateField<{ ast: MarkdownNode; decorations: DecorationSet; sectionTitles: DecorationSet }>;
  private modeViewport?: { doc: EditorState['doc']; origin: ViewportAnchor; destinationTop: number | null };
  constructor(parent: HTMLElement, content: string, readonly host: Host) {
    let compositionSequence = 0;
    const finishComposition = (view: EditorView, sequence: number) => { requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!view.dom.isConnected || sequence !== compositionSequence) return;
      if (view.compositionStarted) { finishComposition(view, sequence); return; }
      if (view.state.field(compositionField)) { view.dispatch({ effects: compositionEffect.of(false) }); host.changed(view.state.doc.toString()); }
    })); };
    const preview = StateField.define<{ ast: MarkdownNode; decorations: DecorationSet; sectionTitles: DecorationSet }>({
      create(state) { const ast = parseMarkdown(state.doc.toString()); return { ast, decorations: previewDecorations(state, ast, host), sectionTitles: sectionTitleDecorations(state, ast) }; },
      update(value, transaction) { if (transaction.state.field(compositionField)) return { ast: value.ast, decorations: value.decorations.map(transaction.changes), sectionTitles: value.sectionTitles.map(transaction.changes) };
        const composed = transaction.startState.field(compositionField);
        let ast = value.ast;
        if (transaction.docChanged || composed) {
          const source = transaction.newDoc.toString();
          let ranges = 0, partial: MarkdownNode | undefined;
          if (!composed && transaction.newDoc.lines === transaction.startState.doc.lines) {
            transaction.changes.iterChangedRanges((from, to, _, newEnd) => {
              if (++ranges === 1) partial = editParagraph(value.ast, source, from, to, newEnd);
            });
          }
          ast = ranges === 1 && partial ? partial : parseMarkdown(source);
        }
        if (transaction.docChanged || transaction.selection || transaction.effects.length) {
          // Keep measured block heights through edits. Falling back to one text line can
          // move the virtual viewport away from a focused, multi-screen code editor.
          const layouts = new Map<string, BlockLayout>();
          value.decorations.between(0, transaction.startState.doc.length, (from, to, decoration) => {
            const widget = decoration.spec.widget;
            if (widget instanceof BlockWidget) for (const start of [-1, 1]) for (const end of [-1, 1]) {
              const mappedFrom = transaction.changes.mapPos(from, start), mappedTo = transaction.changes.mapPos(to, end);
              if (mappedFrom < mappedTo) layouts.set(`${mappedFrom}:${mappedTo}:${widget.kind}`, widget.layout);
            }
          });
          return { ast, decorations: previewDecorations(transaction.state, ast, host, layouts), sectionTitles: sectionTitleDecorations(transaction.state, ast) };
        } return value; },
      provide: field => [EditorView.decorations.from(field, value => value.decorations), EditorView.outerDecorations.from(field, value => value.sectionTitles)],
    });
    this.preview = preview;
    const keepCursorInListBody = EditorState.transactionFilter.of(transaction => {
      const selection = transaction.selection;
      if (!selection || transaction.startState.field(sourceField) || transaction.effects.some(effect => effect.is(sourceEffect))) return transaction;
      if (transaction.docChanged && !transaction.isUserEvent('delete')) return transaction;
      const decorations = transaction.startState.field(preview).decorations;
      const beforeDelete = transaction.docChanged ? transaction.changes.invertedDesc : undefined;
      const markerBoundary = (offset: number) => {
        let from = offset, to = offset, atBody = false;
        for (const marker = decorations.iter(offset); marker.value && marker.from <= to; marker.next()) {
          const widget = marker.value.spec.widget;
          if (widget instanceof InlineWidget && widget.kind === 'list-number') {
            if (marker.to === offset) atBody = true;
            if (to < marker.to) {
              from = Math.min(from, marker.from);
              to = marker.to;
            }
          }
        }
        return { from, to, atBody: atBody && to === offset };
      };
      const ranges = selection.ranges.map(range => {
        if (range.undirectional) return range;
        const bodyCursor = (position: number) => EditorSelection.cursor(position, 1, range.bidiLevel ?? undefined, range.goalColumn);
        if (beforeDelete) {
          if (!range.empty || range.assoc >= 0) return range;
          // Backspace normally associates its cursor with the preceding box.
          // At the list boundary that box belongs to the number, not the text.
          const oldPosition = beforeDelete.mapPos(range.head, -1);
          return markerBoundary(oldPosition).atBody ? bodyCursor(range.head) : range;
        }
        const start = markerBoundary(range.from), end = markerBoundary(range.to);
        if (range.empty || range.to <= start.to) {
          return start.to !== range.head || (range.assoc < 0 && start.atBody) ? bodyCursor(start.to) : range;
        }
        // Pointer ranges may include a whole marker together with prose.
        // Keyboard extension still stops at the editable start of the body.
        const from = transaction.isUserEvent('select.pointer') ? start.from :
          (range.from === 0 && range.to === transaction.startState.doc.length ? range.from : start.to);
        const to = transaction.isUserEvent('select.pointer') ? end.from : end.to;
        const [anchor, head] = range.anchor < range.head ? [from, to] : [to, from];
        if (anchor === range.anchor && head === range.head) return range;
        return EditorSelection.range(anchor, head, range.goalColumn, range.bidiLevel ?? undefined, range.assoc);
      });
      if (ranges.every((range, index) => range === selection.ranges[index])) return transaction;
      return [transaction, { selection: EditorSelection.create(ranges, selection.mainIndex), sequential: true }];
    });
    const bindings: import('@codemirror/view').KeyBinding[] = [];
    bindings.push({ key: 'ArrowUp', run: view => enterBlockFromProse(view, view.state.field(preview).ast, false) });
    bindings.push({ key: 'ArrowDown', run: view => enterBlockFromProse(view, view.state.field(preview).ast, true) });
    bindings.push({ key: 'Tab', run: view => indentProse(view, view.state.field(preview).ast, false), shift: view => indentProse(view, view.state.field(preview).ast, true) });
    bindings.push({ key: 'Home', run: view => moveToOrderedBoundary(view, 'Home') });
    bindings.push({ key: 'ArrowLeft', run: view => moveToOrderedBoundary(view, 'ArrowLeft') });
    bindings.push({ key: 'Backspace', preventDefault: false, run(view) {
      const { from, to } = view.state.selection.main;
      if (from === to && from > 0 && ['()', '[]', '{}', '""', "''", '``'].includes(view.state.sliceDoc(from - 1, from + 1))) { view.dispatch({ changes: { from: from - 1, to: from + 1 }, selection: { anchor: from - 1 } }); return true; }
      if (!view.state.field(sourceField) && from === to) { const row = view.state.doc.lineAt(from); const prefix = /^#{1,6}\s+/.exec(row.text); if (prefix && from <= row.from + prefix[0].length) { view.dispatch({ changes: { from: row.from, to: row.from + prefix[0].length }, selection: { anchor: row.from } }); return true; } if (deleteParagraphBoundary(view, true) || deleteMarkupBackward(view)) return true; }
      return false;
    } });
    bindings.push({ key: 'Delete', run: view => deleteParagraphBoundary(view, false), preventDefault: false });
    this.view = new EditorView({ parent, state: EditorState.create({ doc: content, extensions: [sourceField, compositionField, paragraphBreaks, tableCursor, preview, keepCursorInListBody, history(), drawSelection(), dropCursor(), rectangularSelection(), orderedMouseSelection, highlightActiveLine(), EditorView.lineWrapping, markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: false }), syntaxHighlighting(defaultHighlightStyle), bracketMatching(), search({ top: true }), Prec.high(keymap.of([{ key: 'Enter', run: view => smartEnter(view, view.state.field(preview).ast) }, { key: 'Shift-Enter', run: view => softEnter(view, view.state.field(preview).ast) }, ...bindings, { key: 'Mod-h', run: openSearchPanel, preventDefault: true }])), keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]), EditorView.contentAttributes.of({ 'aria-label': 'Markdown 文档编辑区', spellcheck: 'false', autocapitalize: 'off' }), EditorView.editorAttributes.of(view => ({ class: 'markdown-editor', 'data-source': String(view.state.field(sourceField)) })),
      EditorView.updateListener.of(update => { if (update.docChanged && !update.state.field(compositionField)) host.changed(update.state.doc.toString()); }),
      EditorView.domEventHandlers({
        compositionstart(event, view) { if (event.isTrusted && view.hasFocus) { compositionSequence++; view.dispatch({ effects: compositionEffect.of(true) }); } return false; },
        compositionend(_event, view) { if (view.state.field(compositionField)) finishComposition(view, compositionSequence); return false; },
        click(event) { const target = (event.target as HTMLElement).closest<HTMLElement>('[data-href]'); if (target && (event.ctrlKey || event.metaKey)) { event.preventDefault(); host.link(target.dataset.href!); return true; } return false; }
      }),
      EditorView.inputHandler.of((view, from, to, text) => {
        if (view.compositionStarted || text.length !== 1) return false;
        // Preview stays frozen briefly after IME commit, but a subsequent typed
        // closing brace must still step over its existing paired character.
        const next = view.state.sliceDoc(to, to + 1); if (from === to && /[)\]}"'`]/.test(text) && next === text) { view.dispatch({ selection: { anchor: to + 1 } }); return true; }
        if (view.state.field(compositionField)) return false;
        if (text === '=' && from !== to) return host.highlightWithEquals?.() !== false ? highlightSelection(view) : false;
        const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`', '*': '*', '~': '~', '=': '=', '^': '^' };
        if (!pairs[text]) return false;
        if (from === to && ['*', '~', '=', '^', '`'].includes(text)) return false;
        if (from === to && /[\p{L}\p{N}]/u.test(next)) return false;
        if (from === to && /["']/.test(text) && /[\p{L}\p{N}]/u.test(view.state.sliceDoc(Math.max(0, from - 1), from))) return false;
        const selected = view.state.sliceDoc(from, to); view.dispatch({ changes: { from, to, insert: text + selected + pairs[text] }, selection: { anchor: from + 1, head: to + 1 } }); return true;
      }),
    ] }) });
    this.view.dispatch({ effects: StateEffect.appendConfig.of([autocompletion({ override: [completeEmoji] }), EditorState.phrases.of({ Find: '查找', Replace: '替换', next: '下一处', previous: '上一处', all: '全部', 'match case': '区分大小写', regexp: '正则表达式', 'by word': '全词匹配', replace: '替换', 'replace all': '全部替换', close: '关闭' })]) });
  }
  get content() { return this.view.state.doc.toString(); }
  get markdownTree() {
    const state = this.view.state;
    return state.field(compositionField) ? undefined : state.field(this.preview).ast;
  }
  get source() { return this.view.state.field(sourceField); }
  setCodeWrap(enabled: boolean) { for (const root of this.view.dom.querySelectorAll<HTMLElement>('.md-code')) (root as any).setCodeWrap?.(enabled); }
  setCodeAppearance(workbuddy: boolean, githubDark: boolean) { for (const root of this.view.dom.querySelectorAll<HTMLElement>('.md-code')) (root as any).setCodeAppearance?.(workbuddy, githubDark); }
  setSource(source: boolean) {
    if (source === this.source) return;
    const view = this.view;
    const doc = view.state.doc;
    const previous = this.modeViewport;
    const visible = viewportAnchor(view);
    const unchanged = previous?.doc === doc && previous.destinationTop !== null && Math.abs(previous.destinationTop - view.scrollDOM.scrollTop) < 1;
    const target = unchanged ? previous.origin : { ...visible, offset: visible.block ? Math.max(0, visible.offset) : visible.offset };
    const transition = { doc, origin: visible, destinationTop: null as number | null };
    this.modeViewport = transition;
    let selection = view.state.selection.main;
    const focused = document.activeElement?.closest<HTMLElement>('.md-block');
    const nested = focused && widgetEditors.get(focused);
    if (source && focused && nested) {
      const map = (position: number) => codeToSource(view, focused, nested, position);
      selection = EditorSelection.range(map(nested.state.selection.main.anchor), map(nested.state.selection.main.head));
    } else if (source && focused) {
      const ctx = (focused as any).context as Context, cell = document.activeElement?.closest<HTMLElement>('th,td'), field = focused.querySelector<HTMLTextAreaElement>('textarea');
      if (cell) {
        const node = ctx.node.children?.[Number(cell.dataset.row)]?.children?.[Number(cell.dataset.col)], native = window.getSelection();
        if (node && native?.anchorNode && native.focusNode && cell.contains(native.anchorNode) && cell.contains(native.focusNode)) {
          const start = startOf(node), raw = view.state.sliceDoc(start, endOf(node)), base = start + /^\|?[ \t]*/.exec(raw)![0].length;
          const offset = (node: Node, at: number) => { const range = document.createRange(); range.selectNodeContents(cell); range.setEnd(node, at); return range.toString().length; };
          selection = EditorSelection.range(base + offset(native.anchorNode, native.anchorOffset), base + offset(native.focusNode, native.focusOffset));
        }
      } else if (field && document.activeElement === field) { const base = ctx.from + ctx.source.indexOf('\n') + 1; selection = EditorSelection.range(base + field.selectionStart, base + field.selectionEnd); }
    }
    const anchor = selection.anchor, head = selection.head;
    const scroll = EditorView.scrollIntoView(target.position, { y: 'start', yMargin: target.offset });
    view.dom.dataset.source = String(source);
    view.dispatch({ effects: [sourceEffect.of(source), scroll], selection: { anchor, head } });
    view.focus();
    const current = () => view.dom.isConnected && this.modeViewport === transition && view.state.doc === doc
      && view.state.selection.main.anchor === anchor && view.state.selection.main.head === head;
    const align = () => {
      const scroller = view.scrollDOM;
      if (target.atTop) scroller.scrollTop = 0;
      else {
        const top = viewportPositionTop(view, target);
        scroller.scrollTop += top - scroller.getBoundingClientRect().top - target.offset;
      }
      transition.destinationTop = scroller.scrollTop;
    };
    requestAnimationFrame(() => {
      if (!current()) return;
      align();
      requestAnimationFrame(() => {
        if (!current()) return;
        align();
        if (!source) this.focusVisibleWidget(anchor, head);
      });
    });
  }

  private focusVisibleWidget(anchor: number, head: number) {
    const view = this.view, root = widgetAt(view, head);
    if (!root) return;
    const bounds = view.scrollDOM.getBoundingClientRect();
    const visible = (rect: { top: number; bottom: number }) => rect.bottom > bounds.top && rect.top < bounds.bottom;
    const code = widgetEditors.get(root);
    if (code && anchor >= Number(root.dataset.from) && anchor <= Number(root.dataset.to)) {
      const position = sourceToCode(view, root, code, head);
      const rect = code.coordsAtPos(position);
      if (!rect || !visible(rect)) return;
      code.dispatch({ selection: { anchor: sourceToCode(view, root, code, anchor), head: position } });
      code.focus();
    } else if (root.classList.contains('md-table')) {
      const context = (root as any).context as Context;
      for (const [r, row] of (context.node.children ?? []).entries()) for (const [c, cell] of (row.children ?? []).entries()) {
        const start = startOf(cell), end = endOf(cell);
        if (Math.min(anchor, head) < start || Math.max(anchor, head) > end) continue;
        const field = root.querySelector<HTMLElement>(`[data-row="${r}"][data-col="${c}"]`);
        if (!field || !visible(field.getBoundingClientRect())) return;
        field.focus({ preventScroll: true });
        const raw = view.state.sliceDoc(start, end), base = start + /^\|?[ \t]*/.exec(raw)![0].length, node = field.firstChild;
        if (node) {
          restoreNativeSelection(field, anchor - base, head - base);
        }
        return;
      }
    } else if (root.classList.contains('md-math') && visible(root.getBoundingClientRect())) {
      const field = root.querySelector<HTMLTextAreaElement>('textarea');
      if (!field) return;
      const base = blockBodyStart(root);
      field.focus({ preventScroll: true });
      field.setSelectionRange(Math.max(0, anchor - base), Math.max(0, head - base));
    }
  }

  replace(content: string) { if (this.view.state.field(compositionField)) return; if (content !== this.content) this.view.dispatch({ changes: textEdits(this.content, content), annotations: isolateHistory.of('full') }); }
  insertImage(url: string, alt = '图片') { const label = alt.replace(/[\[\]\\\r\n]/g, ' '); const markdown = `![${label}](${url})`; insertBlock(this.view, markdown, markdown.length + 2); }
  action(action: string) { return editorAction(this.view, action); }
  highlightSelection() { return highlightSelection(this.view); }
  capturePrintSelection(): import('../shared/print').PrintSelection | undefined {
    const view = this.view, active = document.activeElement as HTMLElement | null;
    const root = active?.closest<HTMLElement>('.md-block');
    const nested = root && widgetEditors.get(root);
    let { from, to } = view.state.selection.main;
    if (root && nested && active && nested.dom.contains(active)) {
      from = codeToSource(view, root, nested, nested.state.selection.main.from);
      to = codeToSource(view, root, nested, nested.state.selection.main.to);
    } else if (root && active?.matches('th[contenteditable=true],td[contenteditable=true]')) {
      const context = (root as any).context as Context;
      const cell = context.node.children?.[Number(active.dataset.row)]?.children?.[Number(active.dataset.col)];
      const selection = nativeSelection(active);
      if (!cell || !selection) return undefined;
      const start = startOf(cell), raw = view.state.sliceDoc(start, endOf(cell));
      const base = start + /^\|?[ \t]*/.exec(raw)![0].length;
      from = base + Math.min(selection.anchor, selection.head); to = base + Math.max(selection.anchor, selection.head);
    } else if (root && active instanceof HTMLTextAreaElement) {
      const base = blockBodyStart(root); from = base + active.selectionStart; to = base + active.selectionEnd;
    }
    return from < to ? { from, to } : undefined;
  }
  captureFocus(): () => boolean {
    const view = this.view, doc = view.state.doc, active = document.activeElement as HTMLElement | null;
    const root = active?.closest<HTMLElement>('.md-block');
    const nested = root ? widgetEditors.get(root) : undefined;
    const code = active && nested?.dom.contains(active) ? nested : undefined;
    const selection = code?.state.selection ?? view.state.selection;
    const cell = active?.matches('th[contenteditable=true],td[contenteditable=true]') ? active : null;
    const native = cell ? nativeSelection(cell) : null;
    const field = active instanceof HTMLTextAreaElement ? active : null;
    const textRange = field ? { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection } : null;
    return () => {
      if (!view.dom.isConnected || view.state.doc !== doc || (active && !active.isConnected)) return false;
      if (code && root && widgetEditors.get(root) === code) { code.dispatch({ selection }); code.focus(); }
      else if (cell && native) { cell.focus({ preventScroll: true }); restoreNativeSelection(cell, native.anchor, native.head); }
      else if (field && textRange) {
        // Formula inputs are hidden when neither hovered nor focused. Make the
        // field focusable first, then let :focus-within keep it visible.
        const display = field.style.display;
        if (root?.classList.contains('md-math')) field.style.display = 'block';
        field.focus({ preventScroll: true }); field.style.display = display;
        field.setSelectionRange(textRange.start, textRange.end, textRange.direction);
      }
      else if (active && !view.dom.contains(active)) active.focus({ preventScroll: true });
      else { view.dispatch({ selection }); view.focus(); }
      return true;
    };
  }
  focus() { this.view.focus(); }
  destroy() { this.view.destroy(); }
}

export async function exportHTML(source: string, host: Host): Promise<string> {
  const root = document.createElement('article');
  const render = (node: MarkdownNode): Node => {
    if (node.type === 'heading') return renderHeading(node, host);
    if (node.type === 'thematicBreak') return document.createElement('hr');
    if (node.type === 'code') { const pre = document.createElement('pre'); const code = document.createElement('code'); code.textContent = node.value ?? ''; pre.append(code); return pre; }
    if (node.type === 'table') { const table = document.createElement('table'); (node.children ?? []).forEach((row, index) => { const tr = document.createElement('tr'); (row.children ?? []).forEach((cell, col) => { const td = document.createElement(index || node.header === false ? 'td' : 'th'); td.style.textAlign = node.align?.[col] ?? ''; for (const child of cell.children ?? []) td.append(renderNode(child, host)); tr.append(td); }); table.append(tr); }); return table; }
    if (['list', 'listItem', 'blockquote'].includes(node.type)) {
      const element = document.createElement(node.type === 'list' ? node.ordered ? 'ol' : 'ul' : node.type === 'listItem' ? 'li' : 'blockquote');
      if (node.type === 'list' && node.ordered) (element as HTMLOListElement).start = node.start ?? 1;
      const task = node.type === 'listItem' && node.checked != null;
      if (task) { const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.disabled = true; checkbox.defaultChecked = checkbox.checked = !!node.checked; checkbox.setAttribute('aria-label', node.checked ? '已完成' : '未完成'); element.append(checkbox); }
      for (const [index, child] of (node.children ?? []).entries()) {
        if (task && index === 0 && child.type === 'paragraph') { const text = document.createElement('span'); appendChildren(text, child.children ?? [], host); element.append(text); }
        else element.append(render(child));
      }
      return element;
    }
    return renderNode(node, host);
  }; for (const child of parseMarkdown(source).children ?? []) {
    if (child.type === 'yaml' || child.type === 'definition') continue;
    if (child.type === 'code' && child.lang !== 'mermaid' && host.workbuddy?.()) {
      const value = child.value ?? ''; const pre = document.createElement('pre'); pre.className = 'wb-code'; const code = document.createElement('code');
      const colored = host.githubDark?.() ? await tokenizeGithub(value, child.lang ?? '').catch(() => null) : null;
      const lines = colored ?? value.split('\n').map(content => [{ content, color: '#e1e4e8', fontStyle: 0 }]);
      for (const [index, tokens] of lines.entries()) {
        const line = document.createElement('span'); line.className = 'line';
        for (const token of tokens) { const span = document.createElement('span'); span.textContent = token.content; span.style.color = token.color ?? '#e1e4e8'; if ((token.fontStyle ?? 0) & 1) span.style.fontStyle = 'italic'; if ((token.fontStyle ?? 0) & 2) span.style.fontWeight = '700'; line.append(span); }
        code.append(line); if (index < lines.length - 1) code.append(document.createTextNode('\n'));
      }
      pre.append(code); root.append(pre); continue;
    }
    if (child.type === 'code' && child.lang === 'mermaid') {
      try { const { default: mermaid } = await import('mermaid'); mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false }); const diagram = await mermaid.render(`export-${crypto.randomUUID()}`, child.value ?? ''); const block = document.createElement('div'); block.innerHTML = DOMPurify.sanitize(diagram.svg, { USE_PROFILES: { svg: true, svgFilters: true } }); root.append(block); continue; } catch { /* Incomplete diagrams remain readable as code. */ }
    }
    root.append(render(child));
  } return root.innerHTML;
}
