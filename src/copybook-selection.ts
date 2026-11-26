import diff from 'fast-diff';
import { parseMarkdown, startOf, endOf, type MarkdownNode } from './markdown';
import type { PrintSelection } from '../shared/print';

interface Projection { text: string; positions: PrintSelection[] }
// PDF line breaks and ligatures differ from Markdown. Keep original UTF-16
// offsets alongside normalized glyphs, so a drag never searches by substring
// (which would pick the wrong occurrence in repeated paragraphs).
function normalized(text: string, position: (from: number, to: number) => PrintSelection): Projection {
  const result: Projection = { text: '', positions: [] };
  let offset = 0;
  for (const character of text) {
    const value = character.normalize('NFKC').replace(/\s/gu, '');
    result.text += value;
    for (let i = 0; i < value.length; i++) result.positions.push(position(offset, offset + character.length));
    offset += character.length;
  }
  return result;
}

function sourceProjection(source: string, scope?: PrintSelection) {
  const projection: Projection = { text: '', positions: [] };
  const structures: Array<{ from: number; to: number; first: number; last: number }> = [];
  const visit = (node: MarkdownNode) => {
    const from = startOf(node), to = endOf(node), first = projection.positions.length;
    if (scope && node.type !== 'root' && (to <= scope.from || from >= scope.to)) return;
    if (node.children) node.children.forEach(visit);
    else if (['text', 'inlineCode', 'code', 'inlineMath', 'math'].includes(node.type) && node.lang?.toLowerCase() !== 'mermaid') {
      const raw = source.slice(from, to), value = node.type === 'text' ? (node.value ?? '').replace(/==([^=\n]+)==/g, '$1') : node.value ?? '';
      // Align decoded Markdown text (entities, escapes, code delimiters) with
      // its original source. Deleted syntax belongs to the adjacent glyph.
      const offsets: PrintSelection[] = []; let rawOffset = 0;
      for (const [operation, text] of diff(raw, value)) {
        if (operation === 0) {
          for (let i = 0; i < text.length; i++) offsets.push({ from: from + rawOffset + i, to: from + rawOffset + i + 1 });
        } else if (operation === 1) {
          const previous = offsets.at(-1)?.to ?? from;
          for (let i = 0; i < text.length; i++) offsets.push({ from: previous, to: from + rawOffset });
        }
        if (operation !== 1) rawOffset += text.length;
      }
      const atomic = node.type === 'math' || node.type === 'inlineMath';
      const part = normalized(value, (a, b) => atomic ? { from, to } : { from: offsets[a]?.from ?? from, to: offsets[b - 1]?.to ?? to });
      for (let i = 0; i < part.text.length; i++) {
        const position = part.positions[i];
        if (scope && (position.to <= scope.from || position.from >= scope.to)) continue;
        projection.text += part.text[i]; projection.positions.push(position);
      }
    }
    const last = projection.positions.length;
    if (last > first && ['table', 'code'].includes(node.type)) structures.push({ from, to, first, last });
  };
  visit(parseMarkdown(source));
  return { ...projection, structures };
}

export function mapCopybookSelection(source: string, pdfText: string, scope?: PrintSelection) {
  const original = sourceProjection(source, scope);
  const printed = normalized(pdfText, (from, to) => ({ from, to }));
  const matches: Array<{ pdf: PrintSelection; source: PrintSelection; index: number }> = [];
  let a = 0, b = 0;
  for (const [operation, text] of diff(original.text, printed.text)) {
    if (operation === 0) for (let i = 0; i < text.length; i++) matches.push({ pdf: printed.positions[b + i], source: original.positions[a + i], index: a + i });
    if (operation !== 1) a += text.length;
    if (operation !== -1) b += text.length;
  }
  return (from: number, to: number): PrintSelection | undefined => {
    const selected = matches.filter(match => match.pdf.to > from && match.pdf.from < to);
    if (!selected.length) return;
    const first = selected[0], last = selected.at(-1)!;
    let start = first.source.from, end = last.source.to;
    for (const block of original.structures) {
      if (first.index <= block.first && last.index >= block.last - 1) {
        start = Math.min(start, block.from); end = Math.max(end, block.to);
      }
    }
    if (scope) { start = Math.max(start, scope.from); end = Math.min(end, scope.to); }
    return start < end ? { from: start, to: end } : undefined;
  };
}

/** Read a native, possibly backwards/cross-page selection in the PDF text layer. */
export function selectedPdfText(root: HTMLElement): PrintSelection | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  let from: number | undefined, to: number | undefined;
  for (const span of root.querySelectorAll<HTMLElement>('[data-text-offset]')) {
    if (!range.intersectsNode(span) || !span.firstChild) continue;
    const part = document.createRange(); part.selectNodeContents(span);
    if (range.compareBoundaryPoints(Range.START_TO_START, part) > 0) part.setStart(range.startContainer, range.startOffset);
    if (range.compareBoundaryPoints(Range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
    if (part.collapsed) continue;
    const prefix = document.createRange(); prefix.selectNodeContents(span); prefix.setEnd(part.startContainer, part.startOffset);
    const start = Number(span.dataset.textOffset) + prefix.toString().length;
    from ??= start; to = start + part.toString().length;
  }
  return from !== undefined && to !== undefined && from < to ? { from, to } : undefined;
}
