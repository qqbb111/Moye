import type { Processor } from 'unified';
import type { Literal } from 'mdast';
import type { Construct, State } from 'micromark-util-types';
import type { Extension } from 'mdast-util-from-markdown';

export const ARROWS = {
  '-->': { glyph: '→', command: 'xrightarrow', name: '向右箭头' },
  '<--': { glyph: '←', command: 'xleftarrow', name: '向左箭头' },
  '<-->': { glyph: '↔', command: 'xleftrightarrow', name: '双向箭头' },
  '==>': { glyph: '⇒', command: 'xRightarrow', name: '双线向右箭头' },
  '<==': { glyph: '⇐', command: 'xLeftarrow', name: '双线向左箭头' },
  '<==>': { glyph: '⇔', command: 'xLeftrightarrow', name: '双线双向箭头' },
  '/==/': { glyph: '⇌', command: 'xrightleftharpoons', name: '上下反向箭头' },
} as const;
export type ArrowSymbol = keyof typeof ARROWS;
export type Arrow = { symbol: ArrowSymbol; above: string; below: string };
interface ArrowNode extends Literal { type: 'inlineArrow'; arrow: Arrow }
declare module 'mdast' {
  interface PhrasingContentMap { inlineArrow: ArrowNode }
  interface RootContentMap { inlineArrow: ArrowNode }
}
declare module 'micromark-util-types' { interface TokenTypeMap { inlineArrow: 'inlineArrow' } }
const symbols = Object.keys(ARROWS) as ArrowSymbol[];

function arrowFromSource(source: string): Arrow {
  const symbol = symbols.filter(symbol => source.startsWith(symbol)).sort((a, b) => b.length - a.length)[0];
  const labels: string[] = []; let start = symbol.length;
  while (source[start] === '{' && labels.length < 2) {
    let depth = 1, at = start + 1;
    for (; at < source.length; at++) {
      if (source[at] === '\\') { at++; continue; }
      if (source[at] === '{') depth++;
      if (source[at] === '}' && --depth === 0) break;
    }
    labels.push(source.slice(start + 1, at).replace(/\\([\\{}|])/g, '$1')); start = at + 1;
  }
  return { symbol, above: labels[0] ?? '', below: labels[1] ?? '' };
}
export function arrowText(arrow: Arrow) { return [arrow.above, ARROWS[arrow.symbol].glyph, arrow.below].filter(Boolean).join(' '); }

// Register an inline construct with the existing Markdown parser. Code, math,
// HTML, destinations and escaped punctuation retain their original semantics.
export function remarkArrows(this: Processor) {
  const construct: Construct = {
    name: 'inlineArrow',
    previous(code) { return code === null || !'-=<>/'.includes(String.fromCharCode(code)); },
    tokenize(effects, ok, nok) {
      let prefix = '', groups = 0, depth = 0, escaped = false, length = 0;
      const prefixState: State = code => {
        const next = prefix + (code === null ? '' : String.fromCharCode(code));
        if (code !== null && symbols.some(symbol => symbol.startsWith(next))) {
          if (!prefix) effects.enter('inlineArrow');
          prefix = next; effects.consume(code); return prefixState;
        }
        if (!Object.hasOwn(ARROWS, prefix)) return nok(code);
        if (code === 123) { depth = 1; effects.consume(code); return label; }
        // Do not turn the suffix of a longer operator into an arrow.
        if (code !== null && '-=<>/'.includes(String.fromCharCode(code))) return nok(code);
        effects.exit('inlineArrow'); return ok(code);
      };
      const afterLabel: State = code => {
        if (groups < 2 && code === 123) { depth = 1; effects.consume(code); return label; }
        effects.exit('inlineArrow'); return ok(code);
      };
      const label: State = code => {
        // Keep incomplete input visible and bound failed lookahead on long prose.
        if (code === null || code <= -3 || ++length > 2048) return nok(code);
        effects.consume(code);
        if (escaped) escaped = false;
        else if (code === 92) escaped = true;
        else if (code === 123) depth++;
        else if (code === 125 && --depth === 0) { groups++; return afterLabel; }
        return label;
      };
      return prefixState;
    },
  };
  const fromMarkdown: Extension = {
    enter: { inlineArrow(token) { this.enter({ type: 'inlineArrow', value: '', arrow: { symbol: '-->', above: '', below: '' } }, token); } },
    exit: { inlineArrow(token) {
      const node = this.stack.at(-1) as ArrowNode;
      node.arrow = arrowFromSource(this.sliceSerialize(token)); node.value = arrowText(node.arrow); this.exit(token);
    } },
  };
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ text: { 45: construct, 60: construct, 61: construct, 47: construct } });
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
}

const latexEscapes: Record<string, string> = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '#': '\\#', '%': '\\%', '_': '\\_', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' };
function labelLatex(value: string) {
  const lines: string[] = []; let line = '', width = 0;
  for (const character of value) {
    const size = /[\x00-\x7f]/.test(character) ? .55 : 1;
    if (width + size > 16) { lines.push(line); line = ''; width = 0; }
    line += character; width += size;
  }
  if (line || !lines.length) lines.push(line);
  const text = lines.map(line => `\\text{${line.replace(/[\\{}$&#%_^~]/g, character => latexEscapes[character])}}`);
  return text.length > 1 ? `\\substack{${text.join('\\\\[0.35em]')}}` : text[0];
}
export function arrowLatex(arrow: Arrow) {
  return `\\${ARROWS[arrow.symbol].command}[${labelLatex(arrow.below)}]{${labelLatex(arrow.above)}}`;
}
