// Runs inside the isolated print window after fonts and reference media load.
// Slice real browser line boxes, preserving inline references and punctuation.
// Each resulting row is an unbreakable print fragment with its own rule.
export function layoutCopybook() {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
  for (const block of document.querySelectorAll<HTMLElement>('.copybook-text')) {
    const height = parseFloat(getComputedStyle(block).lineHeight);
    const points: { node: Node; offset: number; y: number }[] = [];
    const range = document.createRange();
    const inspect = (node: Node) => {
      if (node instanceof Text) {
        for (const part of segmenter.segment(node.data)) {
          range.setStart(node, part.index); range.setEnd(node, part.index + part.segment.length);
          const rect = range.getBoundingClientRect();
          if (rect.height && rect.width) points.push({ node, offset: part.index, y: rect.top + rect.height / 2 });
        }
      } else if (node instanceof Element && node.matches('.katex,img,svg')) {
        const rect = node.getBoundingClientRect();
        points.push({ node: node.parentNode!, offset: Array.from(node.parentNode!.childNodes).indexOf(node), y: rect.top + rect.height / 2 });
      } else for (const child of node.childNodes) inspect(child);
    };
    inspect(block);
    if (!points.length) continue;
    const starts = [points[0]];
    for (const point of points.slice(1)) if (Math.abs(point.y - starts.at(-1)!.y) > height * .6) starts.push(point);
    const fragment = document.createDocumentFragment();
    for (let i = 0; i < starts.length; i++) {
      const row = document.createElement('span'); row.className = 'copybook-row';
      if (!i) range.setStart(block, 0); else range.setStart(starts[i].node, starts[i].offset);
      const next = starts[i + 1];
      if (next) range.setEnd(next.node, next.offset); else range.setEnd(block, block.childNodes.length);
      row.append(range.cloneContents());
      // A soft/hard break at the old line boundary must not add another line.
      while (row.lastChild instanceof Text && /[\r\n]+$/.test(row.lastChild.data)) row.lastChild.data = row.lastChild.data.replace(/[\r\n]+$/, '');
      if (row.lastElementChild?.tagName === 'BR' && row.lastElementChild === row.lastChild) row.lastElementChild.remove();
      fragment.append(row);
    }
    block.replaceChildren(fragment);
  }
}
