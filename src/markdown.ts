import { unified, type Processor } from 'unified';
import type { Handle } from 'mdast-util-from-markdown';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { remarkArrows, type Arrow } from './arrows';

export interface MarkdownNode {
  type: string; value?: string; depth?: number; lang?: string; url?: string; alt?: string;
  checked?: boolean | null; ordered?: boolean; start?: number; align?: Array<string | null>; header?: boolean;
  identifier?: string; children?: MarkdownNode[]; arrow?: Arrow;
  destination?: { from: number; to: number };
  position?: { start: { offset: number; line: number; column?: number }; end: { offset: number; line: number; column?: number } };
}
// Capture the parser's exact destination, including escapes, but not <>, alt
// text or title. Keep the standard destination string decoder on token exit.
function destinationRanges(this: Processor) {
  const enter: Handle = function (token) {
    const node = this.stack.at(-1);
    if (node?.type === 'image' || node?.type === 'definition') {
      Object.assign(node, { destination: { from: token.start.offset, to: token.end.offset } });
    }
    this.buffer();
  };
  (this.data().fromMarkdownExtensions ??= []).push({ enter: { resourceDestinationString: enter, definitionDestinationString: enter } });
}
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkArrows).use(destinationRanges);
export const TABLE_WITHOUT_HEADER = '<!-- moye:table-header=off -->';
export const startOf = (node: MarkdownNode) => node.position?.start.offset ?? 0;
export const endOf = (node: MarkdownNode) => node.position?.end.offset ?? 0;
export function parseMarkdown(source: string): MarkdownNode {
  const ast = parser.parse(source) as unknown as MarkdownNode;
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
  if (frontmatter) {
    const end = frontmatter[0].trimEnd().length; ast.children = ast.children?.filter(node => startOf(node) >= end);
    ast.children?.unshift({ type: 'yaml', value: frontmatter[1], position: { start: { offset: 0, line: 1 }, end: { offset: end, line: source.slice(0, end).split('\n').length } } });
  }
  // GFM requires a header row. A local, invisible Markdown comment preserves
  // the ordinary pipe table while recording whether its first row is a header.
  const children = ast.children ?? [];
  for (let index = children.length - 2; index >= 0; index--) {
    const marker = children[index], table = children[index + 1];
    if (marker.type === 'html' && marker.value?.trim() === TABLE_WITHOUT_HEADER && table.type === 'table' && /^\s*$/.test(source.slice(endOf(marker), startOf(table)))) {
      table.header = false;
      table.position = { start: marker.position!.start, end: table.position!.end };
      children.splice(index, 1);
    }
  }
  if (source.includes('[')) {
    const definitions = new Map<string, MarkdownNode>();
    const references: MarkdownNode[] = [];
    walk(ast, node => {
      if (node.type === 'definition' && node.identifier && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
      if (node.type === 'imageReference' || node.type === 'linkReference') references.push(node);
    });
    for (const reference of references) {
      const target = definitions.get(reference.identifier!);
      if (!target) continue;
      reference.type = reference.type === 'imageReference' ? 'image' : 'link';
      reference.url = target.url;
      reference.destination = target.destination;
    }
  }
  return ast;
}
// Reparse one isolated line only when its block boundaries cannot change.
// References can point in either direction, so always reparse those documents.
export function editParagraph(tree: MarkdownNode, source: string, from: number, oldEnd: number, newEnd: number): MarkdownNode | undefined {
  const nodes = tree.children;
  if (!nodes || !tree.position || source.includes('[') || source.includes('\r')) return;
  const index = nodes.findIndex(node => endOf(node) >= from);
  const node = nodes[index], pos = node?.position;
  if (node?.type !== 'paragraph' || !pos || pos.start.column !== 1 || pos.start.line !== pos.end.line ||
      pos.start.offset >= from || oldEnd > pos.end.offset) return;
  const delta = newEnd - oldEnd, start = pos.start.offset, end = pos.end.offset + delta;
  if ((start && source.slice(start - 2, start) !== '\n\n') ||
      (end !== source.length && source.slice(end, end + 2) !== '\n\n')) return;
  const line = source.slice(start, end);
  if (!/^\p{L}/u.test(line) || /[\n\r]/.test(line)) return;
  const fragment = parseMarkdown(line).children;
  if (fragment?.length !== 1 || fragment[0].type !== 'paragraph' || endOf(fragment[0]) !== line.length) return;
  const shift = (item: MarkdownNode, offset: number, lines: number): MarkdownNode => {
    const moved = { ...item };
    const p = item.position;
    if (p) moved.position = {
      start: { ...p.start, offset: p.start.offset + offset, line: p.start.line + lines },
      end: { ...p.end, offset: p.end.offset + offset, line: p.end.line + lines },
    };
    if (item.children) moved.children = item.children.map(child => shift(child, offset, lines));
    return moved;
  };
  const children = nodes.slice();
  children[index] = shift(fragment[0], start, pos.start.line - 1);
  if (delta) for (let i = index + 1; i < children.length; i++) children[i] = shift(children[i], delta, 0);
  const last = { ...tree.position.end, offset: source.length };
  if (last.line === pos.end.line && last.column !== undefined) last.column += delta;
  return { ...tree, children, position: { start: tree.position.start, end: last } };
}
export function walk(node: MarkdownNode, visitor: (node: MarkdownNode, parent?: MarkdownNode) => void, parent?: MarkdownNode) {
  visitor(node, parent); for (const child of node.children ?? []) walk(child, visitor, node);
}
export function plainText(node: MarkdownNode): string { return node.value ?? (node.children ?? []).map(plainText).join(''); }
export function headingSmallPairs(node: MarkdownNode): Array<{ open: MarkdownNode; close: MarkdownNode }> {
  if (node.type !== 'heading' || node.depth !== 2) return [];
  const pairs: Array<{ open: MarkdownNode; close: MarkdownNode }> = [];
  const visit = (parent: MarkdownNode) => {
    const stack: Array<{ node: MarkdownNode; bare: boolean }> = [];
    for (const child of parent.children ?? []) {
      if (child.type === 'html') {
        const value = child.value ?? '';
        // Attribute-bearing tags form a boundary, but are never interpreted as
        // a subtitle. Code/escaped tags are not HTML nodes in the first place.
        if (/^<small(?:\s[^>]*)?>$/i.test(value)) stack.push({ node: child, bare: /^<small>$/i.test(value) });
        else if (/^<\/small>$/i.test(value)) {
          const open = stack.pop();
          if (open?.bare) pairs.push({ open: open.node, close: child });
        }
      }
      visit(child);
    }
  };
  visit(node); return pairs;
}
function headingLabel(node: MarkdownNode, hidden = new Set<MarkdownNode>()): string {
  if (hidden.has(node)) return '';
  if (node.type === 'text') return (node.value ?? '').replace(/==([^=\n]+)==/g, '$1');
  if (node.type === 'html' && /^<\/?mark>$/i.test(node.value ?? '')) return '';
  return node.value ?? (node.children ?? []).map(child => headingLabel(child, hidden)).join('');
}
export function headings(source: string | MarkdownNode) {
  const result: Array<{ level: number; text: string; offset: number; slug: string }> = []; const used = new Map<string, number>();
  walk(typeof source === 'string' ? parseMarkdown(source) : source, node => {
    if (node.type !== 'heading') return;
    const hidden = new Set(headingSmallPairs(node).flatMap(pair => [pair.open, pair.close]));
    const text = headingLabel(node, hidden); const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
    const count = used.get(base) ?? 0; used.set(base, count + 1);
    result.push({ level: node.depth!, text, offset: startOf(node), slug: base + (count ? `-${count}` : '') });
  }); return result;
}
export function tableRows(source: string): string[][] {
  source = source.trim();
  if (source.startsWith(TABLE_WITHOUT_HEADER)) source = source.slice(TABLE_WITHOUT_HEADER.length).trimStart();
  return source.trim().split('\n').map(line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim())).filter((_row, index) => index !== 1);
}
export function serializeTable(rows: string[][], align: Array<string | null> = [], header = true): string {
  const width = Math.max(1, ...rows.map(row => row.length));
  const line = (row: string[]) => '| ' + Array.from({ length: width }, (_, index) => (row[index] ?? '').replace(/(?<!\\)\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |';
  const separator = Array.from({ length: width }, (_, index) => align[index] === 'center' ? ':---:' : align[index] === 'right' ? '---:' : align[index] === 'left' ? ':---' : '---');
  return (header ? '' : TABLE_WITHOUT_HEADER + '\n') + [line(rows[0] ?? ['']), line(separator), ...rows.slice(1).map(line)].join('\n');
}
