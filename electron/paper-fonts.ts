import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const paperFonts = [
  { family: 'Moye Noto Sans SC', basename: 'NotoSansSC-Variable', weight: '100 900', style: 'normal' },
  { family: 'Moye Noto Serif SC', basename: 'NotoSerifSC-Variable', weight: '200 900', style: 'normal' },
  { family: 'Moye Cascadia Mono', basename: 'CascadiaMono', weight: '200 700', style: 'normal' },
  { family: 'Moye Cascadia Mono', basename: 'CascadiaMonoItalic', weight: '200 700', style: 'italic' },
] as const;

type Basename = typeof paperFonts[number]['basename'];
async function fontPath(basename: Basename) {
  const directory = path.resolve(__dirname, '../dist/assets');
  const files = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error; });
  const filename = files.find(file => file.startsWith(basename + '-') && file.endsWith('.woff2'));
  const file = filename ? path.join(directory, filename) : path.resolve(__dirname, '../assets/fonts', basename + '.woff2');
  return file;
}

const paperFontData = new Map<string, Promise<string>>();
export function paperFontURL(basename: Basename) {
  let pending = paperFontData.get(basename);
  if (!pending) {
    pending = fontPath(basename).then(file => fs.readFile(file))
      .then(bytes => 'data:font/woff2;base64,' + bytes.toString('base64'))
      .catch(error => { paperFontData.delete(basename); throw error; });
    paperFontData.set(basename, pending);
  }
  return pending;
}

async function subsetURLs(text: string) {
  const files = await Promise.all(paperFonts.map(face => fontPath(face.basename)));
  const worker = new Worker(path.join(__dirname, 'font-subset.cjs'), { workerData: { files, text } });
  return new Promise<string[]>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('字体处理未完成')));
  });
}

// Keep the full fonts available for PDF and as a safe offline fallback.
export async function paperFontCSS(text: string) {
  const urls = await subsetURLs(text).catch(async error => {
    console.warn('字体精简未完成，改用完整字体', error);
    return Promise.all(paperFonts.map(face => paperFontURL(face.basename)));
  });
  return paperFonts.map(({ family, style, weight }, i) =>
    `@font-face{font-family:'${family}';font-style:${style};font-weight:${weight};font-display:swap;src:url('${urls[i]}') format('woff2')}`
  ).join('\n');
}
