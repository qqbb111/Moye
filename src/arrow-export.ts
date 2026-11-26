import katexCSS from 'katex/dist/katex.css?raw';
import regular from 'katex/dist/fonts/KaTeX_Main-Regular.woff2?inline';

// Native MathML does not stretch these arrows consistently in Chromium PDF.
// Reuse the editor's SVG layout, scoped to arrows so ordinary math is unchanged.
// Captions are literal \text{}; only the regular main font is needed.
const scoped = katexCSS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@font-face\s*\{[^}]*\}/g, '')
  .replace(/([^{}]+)\{([^{}]*)\}/g, (_rule, selectors: string, declarations: string) =>
    `${selectors.split(',').map(selector => `.md-arrow ${selector.trim()}`).join(',')}{${declarations}}`);

export const arrowExportCSS = `
@font-face{font-family:KaTeX_Main;font-style:normal;font-weight:400;src:url('${regular}') format('woff2')}
${scoped}
.md-arrow{display:inline-block;max-width:100%;padding-inline:.16em;vertical-align:baseline;break-inside:avoid;color:inherit}
.md-arrow .katex{font-size:1.08em;color:inherit}
.md-arrow .katex-html{display:inline}
.md-arrow .katex svg{height:100%;max-width:none;max-height:none}
`;
