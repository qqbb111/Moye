import { endOf, headingSmallPairs, startOf, type MarkdownNode } from './markdown';

export type HeadingRange = { from: number; to: number };

/** Display-only ranges for explicitly marked side notes. Never infer meaning from a language or acronym. */
export function sectionHeadingPresentation(node: MarkdownNode): { title: HeadingRange; subtitles: HeadingRange[]; markers: HeadingRange[] } | undefined {
  if (node.type !== 'heading' || node.depth !== 2 || !node.children?.length) return;
  const children = node.children;
  const title = { from: startOf(children[0]), to: endOf(children[children.length - 1]) };
  const pairs = headingSmallPairs(node);
  const ranges = pairs.map(({ open, close }) => ({ from: endOf(open), to: startOf(close) })).filter(range => range.from < range.to);
  // Nested small elements express one secondary level, not repeated shrinking.
  const subtitles = ranges.filter(range => !ranges.some(other => other !== range && other.from <= range.from && other.to >= range.to));
  const markers = pairs.flatMap(({ open, close }) => [open, close].map(part => ({ from: startOf(part), to: endOf(part) })));
  return { title, subtitles, markers };
}

/** Group complete small tags before DOM rendering, retaining strong/link nodes and literal incomplete syntax. */
export function sectionHeadingChildren(node: MarkdownNode): MarkdownNode[] {
  const closing = new Map(headingSmallPairs(node).map(({ open, close }) => [open, close]));
  const children = (nodes: MarkdownNode[], inSmall = false): MarkdownNode[] => {
    const result: MarkdownNode[] = [];
    for (let index = 0; index < nodes.length; index++) {
      const part = nodes[index], close = closing.get(part);
      if (close) {
        const end = nodes.indexOf(close, index + 1);
        if (end >= 0) {
          result.push({ type: inSmall ? 'sectionGroup' : 'sectionSubtitle', children: children(nodes.slice(index + 1, end), true), position: { start: part.position!.start, end: close.position!.end } });
          index = end; continue;
        }
      }
      if (part.type === 'html' && /^<\/?small\b/i.test(part.value ?? '')) result.push({ ...part, type: 'text' });
      else result.push(part.children ? { ...part, children: children(part.children, inSmall) } : part);
    }
    return result;
  };
  return children(node.children ?? []);
}

/** Shared HTML/PDF wrapper. Only an explicit small element receives subtitle styling. */
export function decorateSectionHeading(heading: HTMLElement): void {
  if (heading.tagName !== 'H2' || heading.querySelector(':scope > .md-section-title')) return;
  const title = heading.ownerDocument.createElement('span'); title.className = 'md-section-title';
  title.append(...Array.from(heading.childNodes)); heading.append(title);
  for (const small of title.querySelectorAll('small')) if (!small.parentElement?.closest('small')) small.classList.add('md-section-subtitle');
}
