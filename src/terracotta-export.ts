import sans from '../assets/fonts/NotoSansSC-Variable.woff2?inline';
import serif from '../assets/fonts/NotoSerifSC-Variable.woff2?inline';
import mono from '../assets/fonts/CascadiaMono.woff2?inline';
import monoItalic from '../assets/fonts/CascadiaMonoItalic.woff2?inline';
import documentStyle from './themes/terracotta-document.css?inline';

// Standalone HTML must remain typeset when moved to an offline computer.
// PDF uses the same faces via the main process, avoiding Chromium's data URL limit.
export default `
@font-face{font-family:'Moye Noto Sans SC';font-style:normal;font-weight:100 900;font-display:swap;src:url('${sans}') format('woff2')}
@font-face{font-family:'Moye Noto Serif SC';font-style:normal;font-weight:200 900;font-display:swap;src:url('${serif}') format('woff2')}
@font-face{font-family:'Moye Cascadia Mono';font-style:normal;font-weight:200 700;font-display:swap;src:url('${mono}') format('woff2')}
@font-face{font-family:'Moye Cascadia Mono';font-style:italic;font-weight:200 700;font-display:swap;src:url('${monoItalic}') format('woff2')}
${documentStyle}`;
