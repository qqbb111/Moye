import { parseMarkdown, startOf, endOf, plainText, walk, type MarkdownNode } from './markdown';
import type { PrintSelection } from '../shared/print';

// Clip the original tree, not a Markdown substring: selecting inside **bold**
// must not turn half of its delimiters into printable text.
export function copybookTree(source: string, selection?: PrintSelection): MarkdownNode {
  const tree = parseMarkdown(source);
  const definitions = new Map<string, string>();
  walk(tree, node => { if (node.type === 'definition' && node.identifier && node.url) definitions.set(node.identifier.toLowerCase(), node.url); });
  walk(tree, node => {
    if (node.type !== 'imageReference' && node.type !== 'linkReference') return;
    const url = definitions.get(node.identifier?.toLowerCase() ?? '');
    if (url) { node.type = node.type === 'imageReference' ? 'image' : 'link'; node.url = url; }
  });
  if (!selection) return tree;
  const from = Math.max(0, selection.from), to = Math.min(source.length, selection.to);
  if (from >= to) return { type: 'root', children: [] };
  const clip = (node: MarkdownNode): MarkdownNode | null => {
    const start = startOf(node), end = endOf(node);
    if (node.type !== 'root' && (end <= from || start >= to)) return null;
    if (node.type !== 'root' && from <= start && end <= to) return node;
    if (node.type === 'table') {
      const children = (node.children ?? []).flatMap(row => (row.children ?? []).flatMap(cell => {
        const part = clip(cell); return part ? [{ type: 'paragraph', children: part.children } as MarkdownNode] : [];
      }));
      return { type: 'root', children };
    }
    if (node.children) {
      const children = node.children.map(clip).filter((child): child is MarkdownNode => !!child);
      if (!children.length) return null;
      const skipped = node.type === 'list' ? node.children.findIndex(child => endOf(child) > from) : 0;
      return { ...node, children, ...(node.ordered ? { start: (node.start ?? 1) + Math.max(0, skipped) } : {}) };
    }
    const raw = source.slice(start, end);
    if (node.type === 'inlineArrow') {
      // A partial source selection must not include an unselected label.
      return { type: 'text', value: source.slice(Math.max(from, start), Math.min(to, end)) };
    }
    if (node.type === 'code') {
      const lines = raw.split('\n'), valueLines = (node.value ?? '').split('\n'), fenced = /^(`{3,}|~{3,})/.test(raw);
      let offset = start + (fenced ? lines[0].length + 1 : 0), text = '';
      for (const [index, line] of valueLines.entries()) {
        const original = lines[index + (fenced ? 1 : 0)] ?? '', clean = original.replace(/\r$/, '');
        const base = offset + (clean.endsWith(line) ? clean.length - line.length : 0);
        const left = Math.max(from, base), right = Math.min(to, base + line.length);
        if (left < right) text += line.slice(left - base, right - base);
        if (offset + original.length >= from && offset + original.length < to && index < valueLines.length - 1) text += '\n';
        offset += original.length + 1;
      }
      return text ? { ...node, value: text } : null;
    }
    if (node.type === 'math' || node.type === 'inlineMath' || node.type === 'inlineCode') {
      const value = node.value ?? '';
      let base = raw.indexOf(value);
      if (base < 0) base = node.type === 'math' ? raw.indexOf('\n') + 1 : 1;
      const text = value.slice(Math.max(0, from - start - base), Math.max(0, to - start - base));
      if (!text) return null;
      if (node.type === 'inlineCode') return { ...node, value: text };
      return node.type === 'math' ? { type: 'paragraph', children: [{ type: 'text', value: text }] } : { type: 'text', value: text };
    }
    if (node.type === 'text') {
      const left = Math.max(0, from - start), right = Math.min(raw.length, to - start);
      if (raw === node.value) {
        const markers = [...raw.matchAll(/==([^=\n]+)==/g)].flatMap(match => [match.index, match.index + 1, match.index + match[0].length - 2, match.index + match[0].length - 1]);
        const hidden = new Set(markers);
        return { ...node, value: raw.slice(left, right).split('').filter((_character, index) => !hidden.has(left + index)).join('') };
      }
      return { ...node, value: plainText(parseMarkdown(raw.slice(left, right))) };
    }
    // A partial source selection must never pull in unselected HTML or media.
    // Complete reference nodes were retained above; incomplete ones stay text.
    if (node.type === 'image' || node.type === 'html') return { type: 'text', value: source.slice(Math.max(from, start), Math.min(to, end)) };
    return null;
  };
  return clip(tree) ?? { type: 'root', children: [] };
}
