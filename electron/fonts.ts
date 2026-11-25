import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { COPYBOOK_FONT, type SystemFontsResult } from '../shared/print';

let available = new Set<string>();
let pending: Promise<SystemFontsResult> | undefined;
export function listSystemFonts(): Promise<SystemFontsResult> {
  if (pending) return pending;
  pending = (async () => {
    try {
      if (process.platform !== 'win32') throw new Error('当前平台暂不支持读取系统字体');
      const script = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Add-Type -AssemblyName System.Drawing; $fonts = [System.Drawing.Text.InstalledFontCollection]::new(); try { @($fonts.Families | ForEach-Object { $_.Name } | Sort-Object -Unique) | ConvertTo-Json -Compress } finally { $fonts.Dispose() }";
      const { stdout } = await promisify(execFile)(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
      const result: unknown = JSON.parse(stdout.replace(/^\uFEFF/, ''));
      if (!Array.isArray(result) || !result.every(name => typeof name === 'string')) throw new Error('字体列表格式不正确');
      available = new Set(result.filter(name => name.trim() && name.length <= 200 && !/[\u0000-\u001f\u007f]/.test(name)));
      return { fonts: [...available].sort((a, b) => a.localeCompare(b, 'zh-CN')) };
    } catch { available.clear(); return { fonts: [], message: '无法读取系统字体，可使用内置霞鹜文楷或重试。' }; }
  })().finally(() => { pending = undefined; });
  return pending;
}
export function requirePrintFont(font: string) {
  if (font !== COPYBOOK_FONT && !available.has(font)) throw new Error('所选字体不可用，请重新选择字体');
}
let wenkai: Promise<string> | undefined;
export function bundledWenkai(): Promise<string> {
  return wenkai ??= (async () => {
    // Reuse Vite's existing asset; the packaged application has no source assets.
    const root = path.resolve(__dirname, '../dist/assets');
    const files = await fs.readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error; });
    const filename = files.find(file => /^LXGWWenKai-Regular-[\w-]+\.ttf$/.test(file));
    const file = filename ? path.join(root, filename) : path.resolve(__dirname, '../assets/fonts/LXGWWenKai-Regular.ttf');
    return `data:font/ttf;base64,${(await fs.readFile(file)).toString('base64')}`;
  })().catch(error => { wenkai = undefined; throw error; });
}
